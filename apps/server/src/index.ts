import { serve } from '@hono/node-server';
import {
  createLogger,
  envSchema,
  parseAllowedWebhookOrigins,
  parseApprovalRequiredApiKeys,
  parseApiKeysMap,
  parseEncryptionKey,
} from '@featherwa/shared';
import { EncryptedAuthStore, SqliteStorageAdapter } from '@featherwa/storage';
import {
  BaileysProvider,
  ConnectionLifecycleManager,
  EventBus,
  InboundMessageBuffer,
  MessageService,
  ResourceMonitor,
  SessionManager,
  WebhookDispatcher,
} from '@featherwa/core';
import { createApp } from '@featherwa/api';
import { startStorageMaintenance } from './maintenance.js';

function main(): void {
  const env = envSchema.parse(process.env);
  const encryptionKey = parseEncryptionKey(env.FEATHERWA_ENCRYPTION_KEY);
  const apiKeys = parseApiKeysMap(env.FEATHERWA_API_KEYS);
  const approvalRequiredApiKeys = parseApprovalRequiredApiKeys(
    env.FEATHERWA_APPROVAL_REQUIRED_API_KEYS,
    apiKeys,
  );
  if (approvalRequiredApiKeys.size > 0 && env.FEATHERWA_HUMAN_APPROVAL_SECRET.trim().length < 32) {
    throw new Error(
      'Approval-restricted API keys require a human approval secret of at least 32 characters',
    );
  }
  const allowedWebhookOrigins = parseAllowedWebhookOrigins(env.FEATHERWA_WEBHOOK_ALLOWED_ORIGINS);

  const logger = createLogger({ level: env.LOG_LEVEL, name: 'featherwa-server' });

  const storage = new SqliteStorageAdapter(env.FEATHERWA_DB_PATH, encryptionKey);
  storage.init();
  const maintenance = startStorageMaintenance({
    storage,
    retentionDays: env.FEATHERWA_RETENTION_DAYS,
    logger,
  });

  const authStore = new EncryptedAuthStore(storage, encryptionKey);
  const eventBus = new EventBus(logger);
  const lifecycle = new ConnectionLifecycleManager(logger);
  const provider = new BaileysProvider({ authStore, logger });

  const sessionManager = new SessionManager({
    storage,
    provider,
    lifecycle,
    eventBus,
    logger,
    maxSessions: env.FEATHERWA_MAX_SESSIONS,
  });

  const messageService = new MessageService({
    sessionManager,
    provider,
    eventBus,
    logger,
    storage,
  });

  const webhookDispatcher = new WebhookDispatcher({
    storage,
    eventBus,
    logger,
    timeoutMs: env.FEATHERWA_WEBHOOK_TIMEOUT_MS,
    maxRetries: env.FEATHERWA_WEBHOOK_MAX_RETRIES,
    maxConcurrency: env.FEATHERWA_WEBHOOK_MAX_CONCURRENCY,
    allowedOrigins: allowedWebhookOrigins,
  });

  const resourceMonitor = new ResourceMonitor(sessionManager, {
    getMetrics: () => {
      const wh = webhookDispatcher.getStats();
      return {
        totalReconnects: lifecycle.getTotalReconnects(),
        webhookPending: wh.pendingCount,
        webhookDropped: wh.droppedCount,
      };
    },
  });
  resourceMonitor.start();

  const inboundBuffer = env.FEATHERWA_INBOUND_BUFFER_ENABLED
    ? new InboundMessageBuffer(eventBus)
    : undefined;
  inboundBuffer?.start();

  void sessionManager.recoverPersistedSessions();

  const app = createApp({
    storage,
    sessionManager,
    messageService,
    resourceMonitor,
    eventBus,
    logger,
    apiKeys,
    approvalRequiredApiKeys,
    enableDocsUi: env.FEATHERWA_ENABLE_DOCS_UI,
    allowedWebhookOrigins,
    ...(env.FEATHERWA_HUMAN_APPROVAL_SECRET.length > 0
      ? { humanApprovalSecret: env.FEATHERWA_HUMAN_APPROVAL_SECRET }
      : {}),
    ...(inboundBuffer !== undefined ? { inboundBuffer } : {}),
  });

  webhookDispatcher.recoverPending();
  webhookDispatcher.startPeriodicRecovery();

  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.HOST,
      port: env.PORT,
    },
    (info) => {
      logger.info({ host: info.address, port: info.port }, 'FeatherWA server listening');
    },
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down FeatherWA server');

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await webhookDispatcher.stop();
    await sessionManager.shutdown();
    inboundBuffer?.stop();
    resourceMonitor.stop();
    maintenance.stop();
    storage.close();
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

main();
