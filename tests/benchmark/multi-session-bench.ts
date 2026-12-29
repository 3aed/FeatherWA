/* eslint-disable no-console */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  createLogger,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '@featherwa/shared';
import { EncryptedAuthStore, SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  ResourceMonitor,
  SessionManager,
  type ProviderEventHandler,
  type WhatsAppProvider,
} from '@featherwa/core';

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

interface WorkerSample {
  readonly sessions: number;
  readonly storageMode: 'memory' | 'file';
  readonly journalMode: string;
  readonly rssMb: number;
  readonly heapUsedMb: number;
  readonly externalMb: number;
  readonly cpuTotalMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round((sorted[idx] ?? 0) * 1000) / 1000;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return percentile(sorted, 50);
}

async function runWorker(sessionCount: number, storageMode: 'memory' | 'file'): Promise<void> {
  const logger = createLogger({ level: 'silent' });
  const tempDir = storageMode === 'file' ? mkdtempSync(join(tmpdir(), 'featherwa-bench-')) : null;
  const dbPath = tempDir !== null ? join(tempDir, 'bench.db') : ':memory:';

  const storage = new SqliteStorageAdapter(dbPath);
  storage.init();
  const journalMode = storage.getJournalMode() ?? 'unknown';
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

  const cpuStart = process.cpuUsage();
  for (let i = 1; i <= sessionCount; i += 1) {
    const id = `sim-${i}`;
    sessionManager.createSession(id, 'bench-owner');
    authStore.saveCreds(id, { registrationId: i, noiseKey: 'bench-key' });
    await sessionManager.connectSession(id, 'bench-owner');
  }

  const latencies: number[] = [];
  if (sessionCount > 0) {
    for (let i = 0; i < 200; i += 1) {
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

  const cpuDelta = process.cpuUsage(cpuStart);
  latencies.sort((a, b) => a - b);
  const snap = monitor.snapshot();
  const toMb = (b: number): number => Math.round((b / (1024 * 1024)) * 100) / 100;

  const sample: WorkerSample = {
    sessions: sessionCount,
    storageMode,
    journalMode,
    rssMb: toMb(snap.rssBytes),
    heapUsedMb: toMb(snap.heapUsedBytes),
    externalMb: toMb(snap.externalBytes),
    cpuTotalMs: Math.round(((cpuDelta.user + cpuDelta.system) / 1000) * 100) / 100,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };

  console.log(JSON.stringify(sample));

  await sessionManager.shutdown();
  monitor.stop();
  storage.close();
  if (tempDir !== null) {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runCoordinator(storageMode: 'memory' | 'file', repetitions: number): void {
  const tiers = [0, 1, 5, 10, 25, 50];
  let zeroBaselineRssMb = 0;

  for (const sessions of tiers) {
    const samples: WorkerSample[] = [];
    for (let r = 0; r < repetitions; r += 1) {
      const res = spawnSync(
        process.execPath,
        [import.meta.filename, '--worker', String(sessions), storageMode],
        { encoding: 'utf8' },
      );
      if (res.status !== 0) {
        throw new Error(`Worker failed (${storageMode}, ${sessions}): ${res.stderr}`);
      }
      const line = res.stdout.trim().split('\n').pop() ?? '';
      samples.push(JSON.parse(line) as WorkerSample);
    }

    const medianRssMb = median(samples.map((s) => s.rssMb));
    const peakRssMb = Math.max(...samples.map((s) => s.rssMb));
    if (sessions === 0) {
      zeroBaselineRssMb = medianRssMb;
    }
    const deltaFromZeroMb = Math.round((medianRssMb - zeroBaselineRssMb) * 100) / 100;

    console.log(
      JSON.stringify({
        type: 'simulated-isolated-tier',
        nodeVersion: process.version,
        storageMode,
        journalMode: samples[0]?.journalMode ?? 'unknown',
        repetitions,
        sessions,
        medianRssMb,
        peakRssMb,
        deltaFromZeroMb,
        perSessionRssKb:
          sessions > 0 ? Math.round(((deltaFromZeroMb * 1024) / sessions) * 10) / 10 : 0,
        medianCpuMs: median(samples.map((s) => s.cpuTotalMs)),
        p50Ms: median(samples.map((s) => s.p50Ms)),
        p95Ms: median(samples.map((s) => s.p95Ms)),
        p99Ms: median(samples.map((s) => s.p99Ms)),
      }),
    );
  }
}

async function main(): Promise<void> {
  if (process.argv[2] === '--worker') {
    const count = Number(process.argv[3] ?? '0');
    const mode = process.argv[4] === 'file' ? 'file' : 'memory';
    await runWorker(count, mode);
    return;
  }

  const reps = Number(process.argv[2] ?? '3');
  runCoordinator('memory', reps);
  runCoordinator('file', reps);
}

void main();
