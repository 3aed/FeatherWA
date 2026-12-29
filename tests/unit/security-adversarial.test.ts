import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSafeWebhookUrl,
  createLogger,
  ValidationError,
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

class NullProvider implements WhatsAppProvider {
  private readonly handlers = new Set<ProviderEventHandler>();
  public onEvent(h: ProviderEventHandler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }
  public isConnected(): boolean {
    return true;
  }
  public connect(): Promise<void> {
    return Promise.resolve();
  }
  public disconnect(): Promise<void> {
    return Promise.resolve();
  }
  public logout(): Promise<void> {
    return Promise.resolve();
  }
  public sendMessage(sessionId: string, msg: OutboundMessage): Promise<MessageReceipt> {
    return Promise.resolve({ messageId: 'm1', sessionId, to: msg.to, timestamp: Date.now() });
  }
  public dispose(): Promise<void> {
    this.handlers.clear();
    return Promise.resolve();
  }
  public emit(ev: ProviderEvent): void {
    for (const h of this.handlers) h(ev);
  }
}

describe('Phase 4 adversarial security & data-at-rest tests', () => {
  let tempDir: string | null = null;
  let storage: SqliteStorageAdapter | null = null;
  let sessionManager: SessionManager | null = null;
  let monitor: ResourceMonitor | null = null;

  afterEach(async () => {
    await sessionManager?.shutdown();
    monitor?.stop();
    storage?.close();
    if (tempDir !== null) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('encrypts webhook secrets and delivery payloads at rest in SQLite', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'featherwa-sec-'));
    const dbPath = join(tempDir, 'sec.db');
    const key = randomBytes(32);

    storage = new SqliteStorageAdapter(dbPath, key);
    storage.init();
    storage.createSession({ id: 'sec-s1', ownerId: 'owner-1', status: 'created' });
    storage.upsertWebhook({
      sessionId: 'sec-s1',
      url: 'https://93.184.216.34/hook',
      secret: 'top-secret-webhook-signing-key',
      events: ['*'],
      enabled: true,
    });
    storage.enqueueWebhookDelivery({
      id: 'del-1',
      sessionId: 'sec-s1',
      eventId: 'evt-1',
      eventType: 'message.received',
      payloadJson: JSON.stringify({ secretText: 'confidential-message-body' }),
      url: 'https://93.184.216.34/hook',
      secret: 'top-secret-webhook-signing-key',
      nextAttemptAt: Date.now(),
    });
    storage.close();
    storage = null;

    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    const whRow = rawDb
      .prepare('SELECT secret FROM webhooks WHERE session_id = ?')
      .get('sec-s1') as { secret: string };
    const delRow = rawDb
      .prepare('SELECT payload_json, secret FROM webhook_deliveries WHERE id = ?')
      .get('del-1') as { payload_json: string; secret: string };
    rawDb.close();

    expect(whRow.secret.startsWith('enc:v1:')).toBe(true);
    expect(whRow.secret).not.toContain('top-secret-webhook-signing-key');
    expect(delRow.payload_json.startsWith('enc:v1:')).toBe(true);
    expect(delRow.payload_json).not.toContain('confidential-message-body');
    expect(delRow.secret.startsWith('enc:v1:')).toBe(true);
  });

  it('enforces tenant isolation across every endpoint, key rotation, and self-hosted /docs CSP', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:', randomBytes(32));
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new NullProvider();
    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 10,
    });
    const messageService = new MessageService({ sessionManager, provider, eventBus, logger });
    monitor = new ResourceMonitor(sessionManager);
    monitor.start();

    // Supports zero-downtime key rotation (two keys mapped to owner-1)
    const apiKeys = new Map<string, string>([
      ['owner1-old-key', 'owner-1'],
      ['owner1-new-key', 'owner-1'],
      ['owner2-key', 'owner-2'],
    ]);

    const app = createApp({
      storage,
      sessionManager,
      messageService,
      resourceMonitor: monitor,
      eventBus,
      logger,
      apiKeys,
      enableDocsUi: true,
    });

    const c1 = await app.request('/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'owner1-old-key' },
      body: JSON.stringify({ id: 'iso-s1' }),
    });
    expect(c1.status).toBe(201);

    // Rotated new key can read the same owner-1 session
    const rNew = await app.request('/v1/sessions/iso-s1', {
      headers: { 'x-api-key': 'owner1-new-key' },
    });
    expect(rNew.status).toBe(200);

    // Owner-2 is denied on every session endpoint
    const endpoints: Array<[string, string]> = [
      ['GET', '/v1/sessions/iso-s1'],
      ['POST', '/v1/sessions/iso-s1/connect'],
      ['POST', '/v1/sessions/iso-s1/disconnect'],
      ['POST', '/v1/sessions/iso-s1/logout'],
      ['GET', '/v1/sessions/iso-s1/qr'],
      ['GET', '/v1/sessions/iso-s1/events'],
      ['GET', '/v1/sessions/iso-s1/webhook/stats'],
      ['GET', '/v1/sessions/iso-s1/webhook/dead-letters'],
      ['DELETE', '/v1/sessions/iso-s1/webhook'],
      ['DELETE', '/v1/sessions/iso-s1'],
    ];
    for (const [method, path] of endpoints) {
      const res = await app.request(path, {
        method,
        headers: { 'x-api-key': 'owner2-key' },
      });
      expect(res.status).toBe(403);
    }

    // Self-hosted /docs serves strict CSP and zero unpinned CDN scripts
    const docsRes = await app.request('/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get('content-security-policy')).toContain("default-src 'self'");
    const html = await docsRes.text();
    expect(html).not.toContain('unpkg.com');
  });

  it('blocks SSRF bypass vectors', async () => {
    await expect(assertSafeWebhookUrl('http://[::ffff:127.0.0.1]/hook')).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('http://0.0.0.0/hook')).rejects.toThrow(ValidationError);
    await expect(assertSafeWebhookUrl('https://user@93.184.216.34/hook')).rejects.toThrow(
      ValidationError,
    );
  });
});
