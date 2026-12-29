import { afterEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  RateLimitError,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  SessionManager,
  type ProviderEventHandler,
  type WhatsAppProvider,
} from '@featherwa/core';

class StormTestProvider implements WhatsAppProvider {
  public inFlightConnects = 0;
  public maxObservedConcurrentConnects = 0;
  private readonly handlers = new Set<ProviderEventHandler>();
  private readonly connected = new Set<string>();

  public onEvent(handler: ProviderEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  public isConnected(sessionId: string): boolean {
    return this.connected.has(sessionId);
  }

  public async connect(sessionId: string): Promise<void> {
    this.inFlightConnects += 1;
    if (this.inFlightConnects > this.maxObservedConcurrentConnects) {
      this.maxObservedConcurrentConnects = this.inFlightConnects;
    }
    await new Promise((r) => setTimeout(r, 15));
    this.inFlightConnects -= 1;
    this.connected.add(sessionId);
    this.emit({
      type: 'session.status',
      sessionId,
      status: 'connected',
      previousStatus: 'connecting',
      timestamp: Date.now(),
    });
  }

  public disconnect(sessionId: string): Promise<void> {
    this.connected.delete(sessionId);
    return Promise.resolve();
  }

  public logout(sessionId: string): Promise<void> {
    this.connected.delete(sessionId);
    return Promise.resolve();
  }

  public async sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    await new Promise((r) => setTimeout(r, 20));
    return {
      messageId: `storm-${Date.now()}`,
      sessionId,
      to: message.to,
      timestamp: Date.now(),
    };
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

describe('Phase 2 reliability, concurrency, and backpressure', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;

  afterEach(async () => {
    await sessionManager.shutdown();
    storage.close();
  });

  it('bounds startup recovery concurrency across many persisted sessions', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new StormTestProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 20,
    });

    for (let i = 1; i <= 10; i += 1) {
      storage.createSession({ id: `rec-${i}`, ownerId: 'tenant-1', status: 'connected' });
    }

    await sessionManager.recoverPersistedSessions(3);
    expect(provider.maxObservedConcurrentConnects).toBeLessThanOrEqual(3);
    expect(sessionManager.getCounts().connectedSessions).toBe(10);
  });

  it('handles reconnect storms and cancels pending timers on shutdown', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger, {
      baseDelayMs: 5_000,
      maxDelayMs: 30_000,
      maxAttempts: 5,
    });
    const provider = new StormTestProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 20,
    });

    for (let i = 1; i <= 5; i += 1) {
      sessionManager.createSession(`storm-${i}`, 'tenant-1');
      await sessionManager.connectSession(`storm-${i}`, 'tenant-1');
      provider.emit({
        type: 'session.status',
        sessionId: `storm-${i}`,
        status: 'reconnecting',
        previousStatus: 'connected',
        reason: 'Simulated network drop',
        timestamp: Date.now(),
      });
    }

    expect(lifecycle.getTotalReconnects()).toBe(5);
    await sessionManager.shutdown();
    expect(lifecycle.getAttempts('storm-1')).toBe(0);
  });

  it('enforces per-session outbound concurrency backpressure', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new StormTestProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 5,
    });

    const messageService = new MessageService({
      sessionManager,
      provider,
      eventBus,
      logger,
      maxConcurrentPerSession: 2,
    });

    sessionManager.createSession('bp-1', 'tenant-1');
    await sessionManager.connectSession('bp-1', 'tenant-1');

    const p1 = messageService.sendMessage('bp-1', 'tenant-1', {
      type: 'text',
      to: '15551234567',
      text: 'msg 1',
    });
    const p2 = messageService.sendMessage('bp-1', 'tenant-1', {
      type: 'text',
      to: '15551234567',
      text: 'msg 2',
    });
    await expect(
      messageService.sendMessage('bp-1', 'tenant-1', {
        type: 'text',
        to: '15551234567',
        text: 'msg 3',
      }),
    ).rejects.toThrow(RateLimitError);

    await Promise.all([p1, p2]);
  });
});
