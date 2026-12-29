import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  FeatherWAError,
  type MessageReceipt,
  type OutboundMessage,
} from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  SessionManager,
  type WhatsAppProvider,
} from '@featherwa/core';

class DeferredSendProvider implements WhatsAppProvider {
  public sendCount = 0;
  public shouldFail = false;
  public releaseSend: (() => void) | null = null;

  public onEvent(): () => void {
    return () => {};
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
  public async sendMessage(sessionId: string, msg: OutboundMessage): Promise<MessageReceipt> {
    this.sendCount += 1;
    await new Promise<void>((resolve) => {
      this.releaseSend = resolve;
    });
    if (this.shouldFail) {
      throw new Error('ECONNRESET');
    }
    return {
      messageId: `id-${this.sendCount}`,
      sessionId,
      to: msg.to,
      timestamp: Date.now(),
    };
  }
  public dispose(): Promise<void> {
    return Promise.resolve();
  }
}

describe('Durable idempotency & in-flight deduplication', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;

  afterEach(async () => {
    await sessionManager?.shutdown();
    storage?.close();
  });

  it('deduplicates concurrent in-flight requests, rejects payload conflicts, and persists across restarts', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:', randomBytes(32));
    storage.init();
    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new DeferredSendProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 10,
    });
    const service = new MessageService({
      sessionManager,
      provider,
      eventBus,
      logger,
      storage,
    });

    storage.createSession({ id: 's1', ownerId: 'owner-1', status: 'connected' });
    storage.createSession({ id: 's2', ownerId: 'owner-2', status: 'connected' });

    const p1 = service.sendMessage('s1', 'owner-1', {
      type: 'text',
      to: '15551234567',
      text: 'Hello',
      idempotencyKey: 'k-1',
    });
    const p2 = service.sendMessage('s1', 'owner-1', {
      type: 'text',
      to: '15551234567',
      text: 'Hello',
      idempotencyKey: 'k-1',
    });

    // Different payload with same in-flight key -> 409 conflict
    await expect(
      service.sendMessage('s1', 'owner-1', {
        type: 'text',
        to: '15551234567',
        text: 'Different text',
        idempotencyKey: 'k-1',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });

    provider.releaseSend?.();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(provider.sendCount).toBe(1);
    expect(r1.messageId).toBe(r2.messageId);

    // Simulated restart: fresh MessageService instance on same storage returns cached receipt
    const restartedService = new MessageService({
      sessionManager,
      provider,
      eventBus,
      logger,
      storage,
    });
    const r3 = await restartedService.sendMessage('s1', 'owner-1', {
      type: 'text',
      to: '15551234567',
      text: 'Hello',
      idempotencyKey: 'k-1',
    });
    expect(r3.messageId).toBe(r1.messageId);
    expect(provider.sendCount).toBe(1);

    // Cross-owner isolation: owner-2 using same idempotencyKey on s2 sends independently
    const pOther = restartedService.sendMessage('s2', 'owner-2', {
      type: 'text',
      to: '15551234567',
      text: 'Hello',
      idempotencyKey: 'k-1',
    });
    setTimeout(() => provider.releaseSend?.(), 5);
    const rOther = await pOther;
    expect(rOther.messageId).toBe('id-2');
  });

  it('marks ambiguous network failures and prevents automatic resend', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:', randomBytes(32));
    storage.init();
    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new DeferredSendProvider();
    provider.shouldFail = true;

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 5,
    });
    const service = new MessageService({
      sessionManager,
      provider,
      eventBus,
      logger,
      storage,
    });
    storage.createSession({ id: 's-amb', ownerId: 'owner-1', status: 'connected' });

    const pFail = service.sendMessage('s-amb', 'owner-1', {
      type: 'text',
      to: '15551234567',
      text: 'Ambiguous',
      idempotencyKey: 'k-amb',
    });
    setTimeout(() => provider.releaseSend?.(), 5);
    await expect(pFail).rejects.toThrow('ECONNRESET');

    // Retrying with same key must NOT resend; must return 409 AMBIGUOUS_SEND_STATE
    await expect(
      service.sendMessage('s-amb', 'owner-1', {
        type: 'text',
        to: '15551234567',
        text: 'Ambiguous',
        idempotencyKey: 'k-amb',
      }),
    ).rejects.toBeInstanceOf(FeatherWAError);
    expect(provider.sendCount).toBe(1);
  });
});
