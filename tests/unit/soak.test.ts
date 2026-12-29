import { afterEach, describe, expect, it } from 'vitest';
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

class ShortSoakProvider implements WhatsAppProvider {
  private readonly handlers = new Set<ProviderEventHandler>();
  private readonly connected = new Set<string>();
  private seq = 0;

  public onEvent(handler: ProviderEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  public isConnected(sessionId: string): boolean {
    return this.connected.has(sessionId);
  }

  public connect(sessionId: string): Promise<void> {
    this.connected.add(sessionId);
    for (const h of this.handlers) {
      const ev: ProviderEvent = {
        type: 'session.status',
        sessionId,
        status: 'connected',
        previousStatus: 'connecting',
        timestamp: Date.now(),
      };
      h(ev);
    }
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
    this.seq += 1;
    return Promise.resolve({
      messageId: `ci-soak-${this.seq}`,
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
}

describe('CI-compatible short stability soak test', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;
  let monitor: ResourceMonitor;

  afterEach(async () => {
    await sessionManager.shutdown();
    monitor.stop();
    storage.close();
  });

  it('maintains stable memory and session state across 100 simulated dispatches', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    expect(storage.getJournalMode()).toBe('memory');

    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    const provider = new ShortSoakProvider();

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
      maxConcurrentPerSession: 10,
    });
    monitor = new ResourceMonitor(sessionManager);
    monitor.start();

    for (let i = 1; i <= 5; i += 1) {
      sessionManager.createSession(`ci-soak-${i}`, 'tenant-1');
      await sessionManager.connectSession(`ci-soak-${i}`, 'tenant-1');
    }

    const startHeap = monitor.snapshot().heapUsedBytes;
    for (let i = 0; i < 100; i += 1) {
      const sid = `ci-soak-${(i % 5) + 1}`;
      await messageService.sendMessage(sid, 'tenant-1', {
        type: 'text',
        to: '15551234567',
        text: `soak-${i}`,
      });
    }
    const endSnap = monitor.snapshot();

    expect(endSnap.connectedSessions).toBe(5);
    // Heap growth across 100 simulated dispatches stays well within 32 MB
    expect(endSnap.heapUsedBytes - startHeap).toBeLessThan(32 * 1024 * 1024);
  });
});
