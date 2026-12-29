/* eslint-disable no-console */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

interface MemSample {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
}

function sampleMemory(): MemSample {
  const m = process.memoryUsage();
  const toMb = (b: number): number => Math.round((b / (1024 * 1024)) * 100) / 100;
  return {
    rssMb: toMb(m.rss),
    heapUsedMb: toMb(m.heapUsed),
    heapTotalMb: toMb(m.heapTotal),
    externalMb: toMb(m.external),
  };
}

async function main(): Promise<void> {
  const mode = process.argv[2] ?? 'featherwa';

  if (mode === 'baseline') {
    const t0 = performance.now();
    const baileysEntry = pathToFileURL(
      resolve(process.cwd(), 'packages/core/node_modules/baileys/lib/index.js'),
    ).href;
    const mod = (await import(baileysEntry)) as {
      default: unknown;
      initAuthCreds: () => { registrationId?: number };
    };
    const importMs = Math.round((performance.now() - t0) * 100) / 100;
    const creds = mod.initAuthCreds();
    console.log(
      JSON.stringify({
        mode: 'minimal-baileys-baseline',
        nodeVersion: process.version,
        importMs,
        hasMakeWASocket: typeof mod.default === 'function',
        hasCreds: Boolean(creds.registrationId),
        memory: sampleMemory(),
      }),
    );
    return;
  }

  const t0 = performance.now();
  const { createLogger } = await import('@featherwa/shared');
  const { EncryptedAuthStore, SqliteStorageAdapter } = await import('@featherwa/storage');
  const {
    BaileysProvider,
    ConnectionLifecycleManager,
    EventBus,
    MessageService,
    ResourceMonitor,
    SessionManager,
  } = await import('@featherwa/core');
  const { createApp } = await import('@featherwa/api');

  const logger = createLogger({ level: 'silent' });
  const storage = new SqliteStorageAdapter(':memory:');
  storage.init();
  const authStore = new EncryptedAuthStore(storage, randomBytes(32));
  const eventBus = new EventBus(logger);
  const lifecycle = new ConnectionLifecycleManager(logger);
  const provider = new BaileysProvider({ authStore, logger });
  const sessionManager = new SessionManager({
    storage,
    provider,
    lifecycle,
    eventBus,
    logger,
    maxSessions: 50,
  });
  const messageService = new MessageService({
    sessionManager,
    provider,
    eventBus,
    logger,
  });
  const resourceMonitor = new ResourceMonitor(sessionManager);
  resourceMonitor.start();

  const app = createApp({
    storage,
    sessionManager,
    messageService,
    resourceMonitor,
    eventBus,
    logger,
    apiKeys: new Map([['bench-key', 'bench-owner']]),
  });

  const startupMs = Math.round((performance.now() - t0) * 100) / 100;
  const healthRes = await app.request('/health');
  const snapshot = resourceMonitor.snapshot();

  console.log(
    JSON.stringify({
      mode: 'featherwa-idle-server',
      nodeVersion: process.version,
      startupMs,
      healthStatus: healthRes.status,
      memory: sampleMemory(),
      eventLoopLagMs: snapshot.eventLoopLagMs,
    }),
  );

  await sessionManager.shutdown();
  resourceMonitor.stop();
  storage.close();
}

void main();
