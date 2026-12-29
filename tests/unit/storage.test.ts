import { describe, expect, it, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { EncryptedAuthStore, SqliteStorageAdapter } from '@featherwa/storage';
import { SessionAlreadyExistsError } from '@featherwa/shared';

describe('SqliteStorageAdapter & EncryptedAuthStore', () => {
  let storage: SqliteStorageAdapter | null = null;

  afterEach(() => {
    storage?.close();
    storage = null;
  });

  it('initializes schema, isolates sessions, and encrypts auth state', () => {
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    expect(storage.ping()).toBe(true);

    const key = randomBytes(32);
    const authStore = new EncryptedAuthStore(storage, key);

    storage.createSession({ id: 'sess-1', ownerId: 'owner-a', status: 'created' });
    storage.createSession({ id: 'sess-2', ownerId: 'owner-b', status: 'created' });

    expect(() =>
      storage!.createSession({ id: 'sess-1', ownerId: 'owner-a', status: 'created' }),
    ).toThrow(SessionAlreadyExistsError);

    expect(storage.listSessions('owner-a')).toHaveLength(1);
    expect(storage.listSessions('owner-b')).toHaveLength(1);

    authStore.saveCreds('sess-1', { registrationId: 12345 });
    const rawBlob = storage.getAuthCreds('sess-1');
    expect(rawBlob).toBeDefined();
    expect(rawBlob!.toString('utf8')).not.toContain('12345');

    expect(authStore.loadCreds<{ registrationId: number }>('sess-1')).toEqual({
      registrationId: 12345,
    });
    expect(authStore.loadCreds('sess-2')).toBeUndefined();

    authStore.setKeys('sess-1', {
      'message-secret': { m1: { secret: 'abc' }, m2: { secret: 'def' } },
    });
    expect(authStore.listKeyIds('sess-1', 'message-secret')).toEqual(['m1', 'm2']);
    expect(authStore.getKeys<{ secret: string }>('sess-1', 'message-secret', ['m1'])).toEqual({
      m1: { secret: 'abc' },
    });

    // Delete m1
    authStore.setKeys('sess-1', { 'message-secret': { m1: null } });
    expect(authStore.listKeyIds('sess-1', 'message-secret')).toEqual(['m2']);
  });
});
