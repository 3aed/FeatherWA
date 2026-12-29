/* eslint-disable no-console */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  createLogger,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '../../packages/shared/dist/index.js';
import { EncryptedAuthStore, SqliteStorageAdapter } from '../../packages/storage/dist/index.js';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  ResourceMonitor,
  SessionManager,
  type ProviderEventHandler,
  type WhatsAppProvider,
} from '../../packages/core/dist/index.js';

class SimulatedBenchmarkProvider implements WhatsAppProvider {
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
      messageId: `bench-${this.seq}`,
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

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round((sorted[idx] ?? 0) * 1000) / 1000;
}

async function runTier(sessionCount: number): Promise<void> {
  const logger = createLogger({ level: 'silent' });
  const storage = new SqliteStorageAdapter(':memory:');
  storage.init();
  const authStore = new EncryptedAuthStore(storage, randomBytes(32));
  const eventBus = new EventBus(logger);
  const lifecycle = new ConnectionLifecycleManager(logger);
  const provider = new SimulatedBenchmarkProvider();

  const sessionManager = new SessionManager({
    storage,
    provider,
    lifecycle,
    eventBus,
    logger,
    maxSessions: Math.max(10, sessionCount + 5),
  });
  const messageService = new MessageService({
    sessionManager,
    provider,
    eventBus,
    logger,
    maxConcurrentPerSession: 50,
  });
  const monitor = new ResourceMonitor(sessionManager);
  monitor.start();

  const baseMem = process.memoryUsage().rss;
  for (let i = 1; i <= sessionCount; i += 1) {
    const id = `sim-${i}`;
    sessionManager.createSession(id, 'bench-owner');
    authStore.saveCreds(id, { registrationId: i, noiseKey: 'bench-key' });
    await sessionManager.connectSession(id, 'bench-owner');
  }

  const latencies: number[] = [];
  if (sessionCount > 0) {
    const msgTotal = 200;
    for (let i = 0; i < msgTotal; i += 1) {
      const sid = `sim-${(i % sessionCount) + 1}`;
      const t0 = performance.now();
      await messageService.sendMessage(sid, 'bench-owner', {
        type: 'text',
        to: '15551234567',
        text: 'bench',
      });
      latencies.push(performance.now() - t0);
    }
  }

  latencies.sort((a, b) => a - b);
  const snap = monitor.snapshot();
  const toMb = (b: number): number => Math.round((b / (1024 * 1024)) * 100) / 100;
  const deltaRssMb = toMb(snap.rssBytes - baseMem);

  console.log(
    JSON.stringify({
      type: 'simulated-multi-session',
      nodeVersion: process.version,
      sessions: sessionCount,
      rssMb: toMb(snap.rssBytes),
      deltaRssMb,
      perSessionRssKb:
        sessionCount > 0
          ? Math.round(((snap.rssBytes - baseMem) / sessionCount / 1024) * 10) / 10
          : 0,
      heapUsedMb: toMb(snap.heapUsedBytes),
      externalMb: toMb(snap.externalBytes),
      eventLoopLagMs: snap.eventLoopLagMs,
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
    }),
  );

  await sessionManager.shutdown();
  monitor.stop();
  storage.close();
}

async function main(): Promise<void> {
  for (const count of [0, 1, 5, 10, 25, 50]) {
    await runTier(count);
  }
}

void main();
