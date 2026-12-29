import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorageAdapter } from '@featherwa/storage';
import { startStorageMaintenance } from '../../apps/server/src/maintenance.js';

function makeStorage(): SqliteStorageAdapter {
  const key = randomBytes(32);
  const storage = new SqliteStorageAdapter(':memory:', key);
  storage.init();
  return storage;
}

describe('Storage retention and logout cleanup', () => {
  let storage: SqliteStorageAdapter;

  beforeEach(() => {
    storage = makeStorage();
    storage.createSession({ id: 'sess-a', ownerId: 'owner-1', label: 'A', status: 'created' });
    storage.createSession({ id: 'sess-b', ownerId: 'owner-1', label: 'B', status: 'created' });
  });

  afterEach(() => {
    vi.useRealTimers();
    storage.close();
  });

  it('prunes expired completed/ambiguous idempotency records while preserving unexpired and active in_flight records', () => {
    const now = Date.now();

    storage.insertIdempotencyInFlight('owner-1', 'sess-a', 'k-expired-done', 'fp-1', 1_000);
    storage.completeIdempotencyRecord('owner-1', 'sess-a', 'k-expired-done', '{"ok":true}');

    storage.insertIdempotencyInFlight('owner-1', 'sess-a', 'k-expired-ambig', 'fp-2', 1_000);
    storage.markIdempotencyAmbiguous('owner-1', 'sess-a', 'k-expired-ambig', 'timeout');

    storage.insertIdempotencyInFlight('owner-1', 'sess-a', 'k-expired-inflight', 'fp-3', 1_000);

    storage.insertIdempotencyInFlight('owner-1', 'sess-a', 'k-active-done', 'fp-4', 60_000);
    storage.completeIdempotencyRecord('owner-1', 'sess-a', 'k-active-done', '{"ok":true}');

    const deleted = storage.pruneIdempotencyRecords(now + 5_000);
    expect(deleted).toBe(2);

    expect(
      storage.getIdempotencyRecord('owner-1', 'sess-a', 'k-expired-done', now),
    ).toBeUndefined();
    expect(
      storage.getIdempotencyRecord('owner-1', 'sess-a', 'k-expired-ambig', now),
    ).toBeUndefined();
    expect(
      storage.getIdempotencyRecord('owner-1', 'sess-a', 'k-expired-inflight', now),
    ).toBeDefined();
    expect(storage.getIdempotencyRecord('owner-1', 'sess-a', 'k-active-done', now)).toBeDefined();
  });

  it('prunes expired retry messages while preserving unexpired retry messages', () => {
    const now = Date.now();
    storage.saveRetryMessage('sess-a', 'msg-old', '123@s.whatsapp.net', Buffer.from('old'), 1_000);
    storage.saveRetryMessage(
      'sess-a',
      'msg-fresh',
      '123@s.whatsapp.net',
      Buffer.from('fresh'),
      60_000,
    );

    const deleted = storage.pruneRetryMessages(now + 5_000);
    expect(deleted).toBe(1);
    expect(storage.getRetryMessage('sess-a', 'msg-old', now)).toBeUndefined();
    expect(storage.getRetryMessage('sess-a', 'msg-fresh', now)?.toString('utf8')).toBe('fresh');
  });

  it('runs maintenance on startup and periodically, and cancels the timer on shutdown', () => {
    vi.useFakeTimers();

    const pruneIdempotencyRecords = vi.fn().mockReturnValue(2);
    const pruneRetryMessages = vi.fn().mockReturnValue(1);
    const pruneWebhookDeliveries = vi.fn().mockReturnValue(0);
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };

    const handle = startStorageMaintenance({
      storage: {
        pruneIdempotencyRecords,
        pruneRetryMessages,
        pruneWebhookDeliveries,
      },
      retentionDays: 7,
      logger,
      intervalMs: 3_600_000,
    });

    // Startup run
    expect(pruneIdempotencyRecords).toHaveBeenCalledTimes(1);
    expect(pruneRetryMessages).toHaveBeenCalledTimes(1);
    expect(pruneWebhookDeliveries).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      {
        prunedIdempotency: 2,
        prunedRetryMessages: 1,
        prunedWebhookDeliveries: 0,
      },
      'Pruned expired storage records',
    );

    // Periodic run after 1 hour
    vi.advanceTimersByTime(3_600_000);
    expect(pruneIdempotencyRecords).toHaveBeenCalledTimes(2);
    expect(pruneRetryMessages).toHaveBeenCalledTimes(2);
    expect(pruneWebhookDeliveries).toHaveBeenCalledTimes(2);

    // Shutdown cancels timer
    handle.stop();
    vi.advanceTimersByTime(7_200_000);
    expect(pruneIdempotencyRecords).toHaveBeenCalledTimes(2);
    expect(pruneRetryMessages).toHaveBeenCalledTimes(2);
    expect(pruneWebhookDeliveries).toHaveBeenCalledTimes(2);
  });

  it('handles maintenance errors safely without throwing', () => {
    vi.useFakeTimers();

    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };

    const handle = startStorageMaintenance({
      storage: {
        pruneIdempotencyRecords: () => {
          throw new Error('sqlite busy');
        },
        pruneRetryMessages: () => 0,
        pruneWebhookDeliveries: () => 0,
      },
      retentionDays: 7,
      logger,
    });

    expect(logger.error).toHaveBeenCalledWith({ err: 'sqlite busy' }, 'Storage maintenance failed');
    handle.stop();
  });

  it('clears retry messages only for the logged-out session while preserving other sessions and disconnect state', () => {
    const now = Date.now();
    storage.setAuthCreds('sess-a', Buffer.from('creds-a'));
    storage.setAuthCreds('sess-b', Buffer.from('creds-b'));
    storage.saveRetryMessage(
      'sess-a',
      'msg-a1',
      '111@s.whatsapp.net',
      Buffer.from('proto-a'),
      60_000,
    );
    storage.saveRetryMessage(
      'sess-b',
      'msg-b1',
      '222@s.whatsapp.net',
      Buffer.from('proto-b'),
      60_000,
    );

    // Normal disconnect does not call clearAuthState, so retry messages remain intact.
    expect(storage.getRetryMessage('sess-a', 'msg-a1', now)).toBeDefined();
    expect(storage.getRetryMessage('sess-b', 'msg-b1', now)).toBeDefined();

    // Logout calls clearAuthState('sess-a').
    storage.clearAuthState('sess-a');

    expect(storage.getAuthCreds('sess-a')).toBeUndefined();
    expect(storage.getRetryMessage('sess-a', 'msg-a1', now)).toBeUndefined();

    // Other session's credentials and retry messages remain preserved.
    expect(storage.getAuthCreds('sess-b')).toBeDefined();
    expect(storage.getRetryMessage('sess-b', 'msg-b1', now)?.toString('utf8')).toBe('proto-b');
  });
});
