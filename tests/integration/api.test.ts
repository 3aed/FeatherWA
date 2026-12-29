import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  ResourceMonitor,
  SessionManager,
  type ProviderEventHandler,
  type WhatsAppProvider,
} from '@featherwa/core';
import { createApp } from '@featherwa/api';

/**
 * Explicit simulated provider for Phase 0 integration testing.
 * Never claims real WhatsApp connectivity.
 */
class SimulatedWhatsAppProvider implements WhatsAppProvider {
  private readonly handlers = new Set<ProviderEventHandler>();
  private readonly connected = new Set<string>();

  public onEvent(handler: ProviderEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  public isConnected(sessionId: string): boolean {
    return this.connected.has(sessionId);
  }

  public connect(sessionId: string): Promise<void> {
    this.connected.add(sessionId);
    this.emit({
      type: 'session.status',
      sessionId,
      status: 'connected',
      previousStatus: 'connecting',
      timestamp: Date.now(),
    });
    return Promise.resolve();
  }

  public disconnect(sessionId: string): Promise<void> {
    this.connected.delete(sessionId);
    return Promise.resolve();
  }

  public logout(sessionId: string): Promise<void> {
    this.connected.delete(sessionId);
    return Promise.resolve();
  }

  public sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    return Promise.resolve({
      messageId: `sim-${Date.now()}`,
      sessionId,
      to: message.to,
      timestamp: Date.now(),
    });
  }

  public dispose(): Promise<void> {
    this.connected.clear();
    this.handlers.clear();
    return Promise.resolve();
  }

  private emit(event: ProviderEvent): void {
    for (const h of this.handlers) {
      h(event);
    }
  }
}

describe('API & SessionManager integration (simulated provider)', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;
  let resourceMonitor: ResourceMonitor;

  const apiKeys = new Map<string, string>([
    ['key-tenant-1', 'tenant-1'],
    ['key-tenant-2', 'tenant-2'],
  ]);

  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new SimulatedWhatsAppProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 10,
    });

    const messageService = new MessageService({
      sessionManager,
      provider,
      eventBus,
      logger,
    });

    resourceMonitor = new ResourceMonitor(sessionManager);
    resourceMonitor.start();

    app = createApp({
      storage,
      sessionManager,
      messageService,
      resourceMonitor,
      logger,
      apiKeys,
    });
  });

  afterEach(async () => {
    await sessionManager.shutdown();
    resourceMonitor.stop();
    storage.close();
  });

  it('serves /health and /ready without auth', async () => {
    const health = await app.request('/health');
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { status: string };
    expect(healthJson.status).toBe('ok');

    const ready = await app.request('/ready');
    expect(ready.status).toBe(200);
    const readyJson = (await ready.json()) as { status: string };
    expect(readyJson.status).toBe('ready');
  });

  it('enforces API key authentication and session ownership', async () => {
    const unauth = await app.request('/v1/sessions');
    expect(unauth.status).toBe(401);

    const createRes = await app.request('/v1/sessions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'key-tenant-1',
      },
      body: JSON.stringify({ id: 'wa-main', label: 'Primary' }),
    });
    expect(createRes.status).toBe(201);

    // Tenant 2 cannot read tenant 1's session
    const forbiddenRes = await app.request('/v1/sessions/wa-main', {
      headers: { 'x-api-key': 'key-tenant-2' },
    });
    expect(forbiddenRes.status).toBe(403);

    // Connect and send message as tenant 1
    const connectRes = await app.request('/v1/sessions/wa-main/connect', {
      method: 'POST',
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(connectRes.status).toBe(200);
    const connectJson = (await connectRes.json()) as { session: { status: string } };
    expect(connectJson.session.status).toBe('connected');

    const msgRes = await app.request('/v1/sessions/wa-main/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'key-tenant-1',
      },
      body: JSON.stringify({
        type: 'text',
        to: '1234567890@s.whatsapp.net',
        text: 'Hello from FeatherWA test',
      }),
    });
    expect(msgRes.status).toBe(202);
  });

  it('enforces SSRF webhook validation, payload size limits, and rate limits', async () => {
    const logger = createLogger({ level: 'silent' });
    const limitedApp = createApp({
      storage,
      sessionManager,
      messageService: new MessageService({
        sessionManager,
        provider: new SimulatedWhatsAppProvider(),
        eventBus: new EventBus(logger),
        logger,
      }),
      resourceMonitor,
      logger,
      apiKeys,
      maxBodyBytes: 256,
      rateLimitMaxRequests: 3,
      rateLimitWindowMs: 60_000,
    });

    const createRes = await limitedApp.request('/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({ id: 'wa-sec' }),
    });
    expect(createRes.status).toBe(201);

    // SSRF rejection
    const ssrfRes = await limitedApp.request('/v1/sessions/wa-sec/webhook', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        url: 'http://127.0.0.1:8080/hook',
        secret: 'at-least-16-chars-secret',
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // Oversized body rejection (413)
    const bigRes = await limitedApp.request('/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({ id: 'wa-big', label: 'x'.repeat(500) }),
    });
    expect(bigRes.status).toBe(413);

    // 4th request exceeds rateLimitMaxRequests=3 -> 429
    const rateRes = await limitedApp.request('/v1/sessions', {
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(rateRes.status).toBe(429);
  });
});
