import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createLogger } from '@featherwa/shared';
import { EncryptedAuthStore, SqliteStorageAdapter } from '@featherwa/storage';
import { EventBus } from '@featherwa/core';

/**
 * Reproducible Phase 0 simulated micro-benchmark harness.
 * Measures SQLite encrypted auth throughput and EventBus dispatch latency
 * without real WhatsApp network connections.
 */
describe('Phase 0 simulated benchmark harness', () => {
  it('measures encrypted auth store write/read and EventBus throughput', () => {
    const storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    const key = randomBytes(32);
    const authStore = new EncryptedAuthStore(storage, key);
    storage.createSession({ id: 'bench-1', ownerId: 'bench', status: 'created' });

    const iterations = 100;
    const startWrite = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      authStore.saveCreds('bench-1', { counter: i, token: 'sample-token' });
    }
    const writeMs = performance.now() - startWrite;

    const startRead = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      authStore.loadCreds('bench-1');
    }
    const readMs = performance.now() - startRead;

    const logger = createLogger({ level: 'silent' });
    const bus = new EventBus(logger);
    let received = 0;
    bus.subscribe('session.status', () => {
      received += 1;
    });

    const startBus = performance.now();
    for (let i = 0; i < 1000; i += 1) {
      bus.emit({
        type: 'session.status',
        sessionId: 'bench-1',
        status: 'connected',
        previousStatus: 'connecting',
        timestamp: Date.now(),
      });
    }
    const busMs = performance.now() - startBus;

    expect(received).toBe(1000);
    expect(writeMs).toBeGreaterThanOrEqual(0);
    expect(readMs).toBeGreaterThanOrEqual(0);
    expect(busMs).toBeGreaterThanOrEqual(0);

    bus.clear();
    storage.close();
  });
});
