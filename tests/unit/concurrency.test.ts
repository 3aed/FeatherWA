import { afterEach, describe, expect, it } from 'vitest';
import {
  ConcurrencyError,
  createLogger,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  SessionManager,
  type ProviderEventHandler,
  type WhatsAppProvider,
} from '@featherwa/core';

class DeferredConnectProvider implements WhatsAppProvider {
  public connectCalls = 0;
  private readonly handlers = new Set<ProviderEventHandler>();
  public releaseConnect: (() => void) | null = null;

  public onEvent(handler: ProviderEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  public isConnected(): boolean {
    return false;
  }

  public connect(): Promise<void> {
    this.connectCalls += 1;
    return new Promise<void>((resolve) => {
      this.releaseConnect = resolve;
    });
  }

  public disconnect(): Promise<void> {
    return Promise.resolve();
  }

  public logout(): Promise<void> {
    return Promise.resolve();
  }

  public sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    return Promise.resolve({
      messageId: 'm1',
      sessionId,
      to: message.to,
      timestamp: Date.now(),
    });
  }

  public dispose(): Promise<void> {
    this.handlers.clear();
    return Promise.resolve();
  }

  public emit(event: ProviderEvent): void {
    for (const h of this.handlers) {
      h(event);
    }
  }
}

describe('Session concurrency and lifecycle regression', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;

  afterEach(async () => {
    await sessionManager.shutdown();
    storage.close();
  });

  it('prevents overlapping connectSession calls and ignores stale events after disconnect', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger, {
      baseDelayMs: 50,
      maxDelayMs: 200,
      maxAttempts: 3,
    });
    const provider = new DeferredConnectProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 5,
    });

    sessionManager.createSession('s-conc', 'owner-1');

    const firstConnect = sessionManager.connectSession('s-conc', 'owner-1');
    await expect(sessionManager.connectSession('s-conc', 'owner-1')).rejects.toThrow(
      ConcurrencyError,
    );

    provider.releaseConnect?.();
    await firstConnect;
    expect(provider.connectCalls).toBe(1);

    // Transition to connected, then disconnect
    provider.emit({
      type: 'session.status',
      sessionId: 's-conc',
      status: 'connected',
      previousStatus: 'connecting',
      timestamp: Date.now(),
    });
    await sessionManager.disconnectSession('s-conc', 'owner-1');

    // Stale reconnecting event after disconnect must be ignored
    provider.emit({
      type: 'session.status',
      sessionId: 's-conc',
      status: 'reconnecting',
      previousStatus: 'connected',
      timestamp: Date.now(),
    });
    expect(sessionManager.getSession('s-conc', 'owner-1').status).toBe('disconnected');
  });
});
