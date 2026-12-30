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
  public sendCalls = 0;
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

  public requestPairingCode(sessionId: string, phoneNumber: string): Promise<string> {
    return Promise.resolve(`PAIR-${sessionId.slice(0, 4).toUpperCase()}-${phoneNumber.slice(-4)}`);
  }

  public sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    this.sendCalls += 1;
    return Promise.resolve({
      messageId: `sim-${this.sendCalls}`,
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

  public emit(event: ProviderEvent): void {
    for (const h of this.handlers) {
      h(event);
    }
  }
}

describe('API & SessionManager integration (simulated provider)', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;
  let resourceMonitor: ResourceMonitor;
  let eventBus: EventBus;
  let provider: SimulatedWhatsAppProvider;

  const apiKeys = new Map<string, string>([
    ['key-tenant-1', 'tenant-1'],
    ['key-tenant-2', 'tenant-2'],
  ]);

  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    provider = new SimulatedWhatsAppProvider();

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
      storage,
    });

    resourceMonitor = new ResourceMonitor(sessionManager);
    resourceMonitor.start();

    app = createApp({
      storage,
      sessionManager,
      messageService,
      resourceMonitor,
      eventBus,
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
    expect(healthJson).toEqual({ status: 'ok' });

    const ready = await app.request('/ready');
    expect(ready.status).toBe(200);
    const readyJson = (await ready.json()) as { status: string };
    expect(readyJson.status).toBe('ready');

    const unauthMetrics = await app.request('/metrics');
    expect(unauthMetrics.status).toBe(401);

    const metrics = await app.request('/metrics', {
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(metrics.status).toBe(200);
    const metricsText = await metrics.text();
    expect(metricsText).toContain('featherwa_process_rss_bytes');
    expect(metricsText).toContain('featherwa_sessions_active');

    const openapi = await app.request('/v1/openapi.json');
    expect(openapi.status).toBe(200);
    const spec = (await openapi.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/v1/sessions/{id}/messages']).toBeDefined();

    // Docs UI disabled by default
    const docsDisabled = await app.request('/docs');
    expect(docsDisabled.status).toBe(404);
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
        provider,
        eventBus,
        logger,
        storage,
      }),
      resourceMonitor,
      eventBus,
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

  it('rate limits only failed authentication, ignoring spoofed headers and preserving valid clients', async () => {
    const logger = createLogger({ level: 'silent' });
    const limitedApp = createApp({
      storage,
      sessionManager,
      messageService: new MessageService({
        sessionManager,
        provider,
        eventBus,
        logger,
        storage,
      }),
      resourceMonitor,
      eventBus,
      logger,
      apiKeys,
      authFailureRateLimitMaxRequests: 3,
    });
    expect((await limitedApp.request('/v1/sessions')).status).toBe(401);
    expect(
      (
        await limitedApp.request('/v1/sessions', {
          headers: { 'x-api-key': 'bad-key-1', 'x-forwarded-for': '192.0.2.1' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await limitedApp.request('/metrics', {
          headers: { 'x-api-key': 'bad-key-2', 'x-forwarded-for': '192.0.2.2' },
        })
      ).status,
    ).toBe(401);
    const rejected = await limitedApp.request('/v1/sessions', {
      headers: { 'x-api-key': 'bad-key-3', 'x-forwarded-for': '192.0.2.3' },
    });
    expect(rejected.status).toBe(429);
    expect(Number(rejected.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await limitedApp.request('/health')).status).toBe(200);
    // All callers in this test share the unknown-peer bucket, just like clients behind one proxy.
    for (let i = 0; i < 5; i++) {
      expect(
        (await limitedApp.request('/v1/sessions', { headers: { 'x-api-key': 'key-tenant-1' } }))
          .status,
      ).toBe(200);
    }
    expect(
      (await limitedApp.request('/v1/sessions', { headers: { 'x-api-key': 'key-tenant-2' } }))
        .status,
    ).toBe(200);
    expect(
      (await limitedApp.request('/metrics', { headers: { 'x-api-key': 'key-tenant-2' } })).status,
    ).toBe(200);
    expect((await limitedApp.request('/v1/sessions')).status).toBe(429);
  });

  it('supports owner-scoped QR, pairing code, idempotent send, and logout', async () => {
    await app.request('/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({ id: 'wa-p1' }),
    });

    provider.emit({
      type: 'session.qr',
      sessionId: 'wa-p1',
      qr: '2@simulated-qr-data',
      expiresAt: Date.now() + 30_000,
      timestamp: Date.now(),
    });

    // Cross-owner QR access must be rejected
    const qrForbidden = await app.request('/v1/sessions/wa-p1/qr', {
      headers: { 'x-api-key': 'key-tenant-2' },
    });
    expect(qrForbidden.status).toBe(403);

    const qrOk = await app.request('/v1/sessions/wa-p1/qr', {
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(qrOk.status).toBe(200);
    expect(((await qrOk.json()) as { qr: string }).qr).toBe('2@simulated-qr-data');

    const pairRes = await app.request('/v1/sessions/wa-p1/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({ phoneNumber: '15551234567' }),
    });
    expect(pairRes.status).toBe(200);
    expect(((await pairRes.json()) as { pairingCode: string }).pairingCode).toBe('PAIR-WA-P-4567');

    // Connect clears QR
    await app.request('/v1/sessions/wa-p1/connect', {
      method: 'POST',
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    const qrAfterConnect = await app.request('/v1/sessions/wa-p1/qr', {
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(qrAfterConnect.status).toBe(404);

    // Idempotent send
    const send1 = await app.request('/v1/sessions/wa-p1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        type: 'text',
        to: '1234567890@s.whatsapp.net',
        text: 'Hello',
        idempotencyKey: 'idem-1',
      }),
    });
    const send2 = await app.request('/v1/sessions/wa-p1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        type: 'text',
        to: '1234567890@s.whatsapp.net',
        text: 'Hello',
        idempotencyKey: 'idem-1',
      }),
    });
    expect(send1.status).toBe(202);
    expect(send2.status).toBe(202);
    const r1 = (await send1.json()) as { receipt: { messageId: string } };
    const r2 = (await send2.json()) as { receipt: { messageId: string } };
    expect(r1.receipt.messageId).toBe(r2.receipt.messageId);
    expect(provider.sendCalls).toBe(1);

    // Normalizes leading '+' and returns 400 on invalid recipient
    const plusSend = await app.request('/v1/sessions/wa-p1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        type: 'text',
        to: '+1234567890@s.whatsapp.net',
        text: 'Normalized plus',
      }),
    });
    expect(plusSend.status).toBe(202);
    expect(((await plusSend.json()) as { receipt: { to: string } }).receipt.to).toBe(
      '1234567890@s.whatsapp.net',
    );

    const badRecipient = await app.request('/v1/sessions/wa-p1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        type: 'text',
        to: 'invalid-recipient',
        text: 'Should fail',
      }),
    });
    expect(badRecipient.status).toBe(400);

    // Webhook stats and dead-letters endpoints enforce ownership
    const statsRes = await app.request('/v1/sessions/wa-p1/webhook/stats', {
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(statsRes.status).toBe(200);
    const dlqForbidden = await app.request('/v1/sessions/wa-p1/webhook/dead-letters', {
      headers: { 'x-api-key': 'key-tenant-2' },
    });
    expect(dlqForbidden.status).toBe(403);

    // Audio message schema validation
    const audioSend = await app.request('/v1/sessions/wa-p1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'key-tenant-1' },
      body: JSON.stringify({
        type: 'audio',
        to: '1234567890',
        mediaUrl: 'https://93.184.216.34/sample.ogg',
        mimeType: 'audio/ogg; codecs=opus',
        ptt: true,
      }),
    });
    expect(audioSend.status).toBe(202);

    // Logout transitions to logged_out
    const logoutRes = await app.request('/v1/sessions/wa-p1/logout', {
      method: 'POST',
      headers: { 'x-api-key': 'key-tenant-1' },
    });
    expect(logoutRes.status).toBe(200);
    expect(((await logoutRes.json()) as { session: { status: string } }).session.status).toBe(
      'logged_out',
    );
  });
});
