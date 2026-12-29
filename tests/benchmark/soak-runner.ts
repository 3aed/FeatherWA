/* eslint-disable no-console */
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

class SoakSimulatedProvider implements WhatsAppProvider {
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
    this.seq += 1;
    return Promise.resolve({
      messageId: `soak-${this.seq}`,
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

function parseNumArg(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] !== undefined) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
}

function parseStrArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] !== undefined) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  // Default: 24 hours (86_400_000 ms), 60s sample interval, 10 simulated sessions
  const durationMs = parseNumArg('--duration-ms', 86_400_000);
  const intervalMs = parseNumArg('--interval-ms', 60_000);
  const sessions = parseNumArg('--sessions', 10);
  const outPath = parseStrArg('--out');
  const storageMode = process.argv.includes('--file') ? 'file' : 'memory';

  if (outPath !== undefined) {
    mkdirSync(dirname(outPath), { recursive: true });
  }

  const tempDir = storageMode === 'file' ? mkdtempSync(join(tmpdir(), 'featherwa-soak-')) : null;
  const dbPath = tempDir !== null ? join(tempDir, 'soak.db') : ':memory:';

  const logger = createLogger({ level: 'silent' });
  const storage = new SqliteStorageAdapter(dbPath);
  storage.init();
  const authStore = new EncryptedAuthStore(storage, randomBytes(32));
  const eventBus = new EventBus(logger);
  const lifecycle = new ConnectionLifecycleManager(logger);
  const provider = new SoakSimulatedProvider();

  const sessionManager = new SessionManager({
    storage,
    provider,
    lifecycle,
    eventBus,
    logger,
    maxSessions: Math.max(10, sessions + 5),
  });
  const messageService = new MessageService({
    sessionManager,
    provider,
    eventBus,
    logger,
  });
  const monitor = new ResourceMonitor(sessionManager);
  monitor.start();

  for (let i = 1; i <= sessions; i += 1) {
    const id = `soak-${i}`;
    sessionManager.createSession(id, 'soak-owner');
    authStore.saveCreds(id, { registrationId: i });
    await sessionManager.connectSession(id, 'soak-owner');
  }

  const startedAt = Date.now();
  const deadline = startedAt + durationMs;
  let tick = 0;
  let failures = 0;

  while (Date.now() < deadline) {
    tick += 1;
    const sid = `soak-${(tick % sessions) + 1}`;
    try {
      await messageService.sendMessage(sid, 'soak-owner', {
        type: 'text',
        to: '15551234567',
        text: `soak-${tick}`,
      });
    } catch {
      failures += 1;
    }

    const snap = monitor.snapshot();
    const toMb = (b: number): number => Math.round((b / (1024 * 1024)) * 100) / 100;
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      tick,
      rssMb: toMb(snap.rssBytes),
      heapUsedMb: toMb(snap.heapUsedBytes),
      heapTotalMb: toMb(snap.heapTotalBytes),
      externalMb: toMb(snap.externalBytes),
      cpuUserMicros: snap.cpuUserMicros,
      cpuSystemMicros: snap.cpuSystemMicros,
      lagMs: snap.eventLoopLagMs,
      connected: snap.connectedSessions,
      failures,
    });
    console.log(line);
    if (outPath !== undefined) {
      appendFileSync(outPath, `${line}\n`, 'utf8');
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }

  await sessionManager.shutdown();
  monitor.stop();
  storage.close();
  if (tempDir !== null) {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

void main();
