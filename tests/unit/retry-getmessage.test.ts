import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { proto } from '@featherwa/core';
import { afterEach, describe, expect, it } from 'vitest';
import { EncryptedAuthStore, SqliteStorageAdapter } from '@featherwa/storage';

describe('Baileys getMessage encrypted retry store', () => {
  let tempDir: string | null = null;
  let storage: SqliteStorageAdapter | null = null;

  afterEach(() => {
    storage?.close();
    storage = null;
    if (tempDir !== null) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('persists encrypted protobuf messages across restarts, enforces isolation & expiration', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'featherwa-retry-'));
    const dbPath = join(tempDir, 'retry.db');
    const key = randomBytes(32);

    storage = new SqliteStorageAdapter(dbPath, key);
    storage.init();
    storage.createSession({ id: 'sess-a', ownerId: 'owner-1', status: 'created' });
    storage.createSession({ id: 'sess-b', ownerId: 'owner-1', status: 'created' });

    const authStore = new EncryptedAuthStore(storage, key);
    const original: proto.IMessage = { conversation: 'Retryable secret text' };
    const encoded = proto.Message.encode(original).finish();

    authStore.saveRetryMessage('sess-a', 'msg-1', '15551234567@s.whatsapp.net', encoded, 60_000, 2);
    authStore.saveRetryMessage('sess-a', 'msg-2', '15551234567@s.whatsapp.net', encoded, 60_000, 2);
    // 3rd message evicts oldest (msg-1) due to maxPerSession=2
    authStore.saveRetryMessage('sess-a', 'msg-3', '15551234567@s.whatsapp.net', encoded, 60_000, 2);
    // Expired message
    storage.saveRetryMessage(
      'sess-a',
      'msg-exp',
      '15551234567@s.whatsapp.net',
      Buffer.from('x'),
      -100,
      10,
    );

    storage.close();
    storage = null;

    // Verify raw SQLite blob is encrypted
    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    const row = rawDb
      .prepare(
        'SELECT encrypted_proto FROM message_retry_cache WHERE session_id = ? AND message_id = ?',
      )
      .get('sess-a', 'msg-3') as { encrypted_proto: Uint8Array };
    rawDb.close();
    expect(Buffer.from(row.encrypted_proto).toString('utf8')).not.toContain(
      'Retryable secret text',
    );

    // Reopen after simulated restart
    storage = new SqliteStorageAdapter(dbPath, key);
    storage.init();
    const reopenedStore = new EncryptedAuthStore(storage, key);

    expect(reopenedStore.loadRetryMessage('sess-a', 'msg-1')).toBeUndefined();
    expect(reopenedStore.loadRetryMessage('sess-a', 'msg-exp')).toBeUndefined();
    expect(reopenedStore.loadRetryMessage('sess-b', 'msg-3')).toBeUndefined();

    const loaded = reopenedStore.loadRetryMessage('sess-a', 'msg-3');
    expect(loaded).toBeDefined();
    const decoded = proto.Message.decode(loaded!);
    expect(decoded.conversation).toBe('Retryable secret text');
  });
});
