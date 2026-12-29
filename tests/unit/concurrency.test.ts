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

  it('emits single session.status event and safely recovers only active persisted sessions', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new DeferredConnectProvider();

    const statusEvents: string[] = [];
    eventBus.subscribe('session.status', (ev) => {
      if (ev.type === 'session.status') {
        statusEvents.push(`${ev.sessionId}:${ev.status}`);
      }
    });

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 10,
    });

    storage.createSession({ id: 's-active', ownerId: 'o1', status: 'connected' });
    storage.createSession({ id: 's-disc', ownerId: 'o1', status: 'disconnected' });
    storage.createSession({ id: 's-out', ownerId: 'o1', status: 'logged_out' });

    const recoveryPromise = sessionManager.recoverPersistedSessions();
    // Wait a microtask for connect() to be called on s-active
    await Promise.resolve();
    provider.releaseConnect?.();
    await recoveryPromise;

    expect(provider.connectCalls).toBe(1);
    expect(statusEvents).toEqual(['s-active:reconnecting', 's-active:connecting']);
    expect(sessionManager.getSession('s-disc', 'o1').status).toBe('disconnected');
    expect(sessionManager.getSession('s-out', 'o1').status).toBe('logged_out');
  });

  it('invalidates expired QR and triggers controlled single reconnect without duplicate sockets', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new DeferredConnectProvider();

    sessionManager = new SessionManager({
      storage,
      provider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 5,
    });

    sessionManager.createSession('s-qr-exp', 'o1');
    const c = sessionManager.connectSession('s-qr-exp', 'o1');
    provider.releaseConnect?.();
    await c;

    // Emit an already-expired QR
    provider.emit({
      type: 'session.qr',
      sessionId: 's-qr-exp',
      qr: 'old-expired-qr',
      expiresAt: Date.now() - 1_000,
      timestamp: Date.now(),
    });
    expect(sessionManager.getSession('s-qr-exp', 'o1').status).toBe('awaiting_qr');

    // Calling getSessionQr invalidates expired QR and triggers 1 controlled reconnect
    expect(sessionManager.getSessionQr('s-qr-exp', 'o1')).toBeUndefined();
    // Second immediate call within cooldown must NOT trigger another reconnect
    expect(sessionManager.getSessionQr('s-qr-exp', 'o1')).toBeUndefined();

    await new Promise((r) => setTimeout(r, 10));
    provider.releaseConnect?.();
    expect(provider.connectCalls).toBe(2);
  });
});
