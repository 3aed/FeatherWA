import { decryptAes256Gcm, encryptAes256Gcm } from '@featherwa/shared';
import type { AuthKeyWriteEntry, StorageAdapter } from './adapter.js';

export interface AuthSerializer<T> {
  stringify(value: T): string;
  parse(raw: string): T;
}

const DEFAULT_SERIALIZER: AuthSerializer<unknown> = {
  stringify: (value) => JSON.stringify(value),
  parse: (raw) => JSON.parse(raw) as unknown,
};

/**
 * Encrypts and persists per-session authentication credentials and signal keys
 * using AES-256-GCM with session-bound Additional Authenticated Data (AAD).
 */
export class EncryptedAuthStore {
  private readonly storage: StorageAdapter;
  private readonly encryptionKey: Buffer;
  private readonly serializer: AuthSerializer<unknown>;

  constructor(
    storage: StorageAdapter,
    encryptionKey: Buffer,
    serializer: AuthSerializer<unknown> = DEFAULT_SERIALIZER,
  ) {
    this.storage = storage;
    this.encryptionKey = encryptionKey;
    this.serializer = serializer;
  }

  public loadCreds<T>(sessionId: string): T | undefined {
    const encrypted = this.storage.getAuthCreds(sessionId);
    if (encrypted === undefined) {
      return undefined;
    }
    const aad = `creds:${sessionId}`;
    const plaintext = decryptAes256Gcm(encrypted, this.encryptionKey, aad).toString('utf8');
    return this.serializer.parse(plaintext) as T;
  }

  public saveCreds<T>(sessionId: string, creds: T): void {
    const aad = `creds:${sessionId}`;
    const serialized = this.serializer.stringify(creds);
    const encrypted = encryptAes256Gcm(serialized, this.encryptionKey, aad);
    this.storage.setAuthCreds(sessionId, encrypted);
  }

  public getKeys<T>(sessionId: string, keyType: string, ids: readonly string[]): Record<string, T> {
    const encryptedMap = this.storage.getAuthKeys(sessionId, keyType, ids);
    const result: Record<string, T> = {};
    for (const [id, encrypted] of encryptedMap.entries()) {
      const aad = `key:${sessionId}:${keyType}:${id}`;
      const plaintext = decryptAes256Gcm(encrypted, this.encryptionKey, aad).toString('utf8');
      result[id] = this.serializer.parse(plaintext) as T;
    }
    return result;
  }

  public setKeys(
    sessionId: string,
    data: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  ): void {
    const entries: AuthKeyWriteEntry[] = [];
    for (const [keyType, keysById] of Object.entries(data)) {
      if (keysById === undefined) continue;
      for (const [keyId, value] of Object.entries(keysById)) {
        if (value === null || value === undefined) {
          entries.push({ keyType, keyId, encryptedBlob: null });
        } else {
          const aad = `key:${sessionId}:${keyType}:${keyId}`;
          const serialized = this.serializer.stringify(value);
          const encryptedBlob = encryptAes256Gcm(serialized, this.encryptionKey, aad);
          entries.push({ keyType, keyId, encryptedBlob });
        }
      }
    }
    this.storage.setAuthKeys(sessionId, entries);
  }

  public listKeyIds(sessionId: string, keyType: string): string[] {
    return this.storage.listAuthKeyIds(sessionId, keyType);
  }

  public clear(sessionId: string): void {
    this.storage.clearAuthState(sessionId);
  }

  public saveRetryMessage(
    sessionId: string,
    messageId: string,
    remoteJid: string,
    protoBytes: Uint8Array,
    ttlMs = 24 * 60 * 60_000,
    maxPerSession = 500,
  ): void {
    const aad = `msg:${sessionId}:${messageId}`;
    const encrypted = encryptAes256Gcm(Buffer.from(protoBytes), this.encryptionKey, aad);
    this.storage.saveRetryMessage(sessionId, messageId, remoteJid, encrypted, ttlMs, maxPerSession);
  }

  public loadRetryMessage(sessionId: string, messageId: string): Buffer | undefined {
    const encrypted = this.storage.getRetryMessage(sessionId, messageId);
    if (encrypted === undefined) {
      return undefined;
    }
    const aad = `msg:${sessionId}:${messageId}`;
    return decryptAes256Gcm(encrypted, this.encryptionKey, aad);
  }
}
