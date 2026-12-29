import type { SessionRecord, SessionStatus, WebhookConfig } from '@featherwa/shared';

export interface CreateSessionInput {
  readonly id: string;
  readonly ownerId: string;
  readonly label?: string;
  readonly status: SessionStatus;
}

export interface UpdateSessionStatusExtra {
  readonly jid?: string;
  readonly lastError?: string | null;
}

export interface AuthKeyWriteEntry {
  readonly keyType: string;
  readonly keyId: string;
  readonly encryptedBlob: Buffer | null;
}

export interface UpsertWebhookInput {
  readonly sessionId: string;
  readonly url: string;
  readonly secret: string;
  readonly events: readonly string[];
  readonly enabled: boolean;
}

/**
 * Persistence contract for FeatherWA.
 * Intentionally excludes message history storage to keep disk and memory minimal.
 */
export interface StorageAdapter {
  init(): void;
  close(): void;
  ping(): boolean;

  createSession(input: CreateSessionInput): SessionRecord;
  getSession(sessionId: string): SessionRecord | undefined;
  listSessions(ownerId?: string): SessionRecord[];
  updateSessionStatus(
    sessionId: string,
    status: SessionStatus,
    extra?: UpdateSessionStatusExtra,
  ): void;
  deleteSession(sessionId: string): boolean;

  getAuthCreds(sessionId: string): Buffer | undefined;
  setAuthCreds(sessionId: string, encryptedBlob: Buffer): void;
  getAuthKeys(sessionId: string, keyType: string, ids: readonly string[]): Map<string, Buffer>;
  setAuthKeys(sessionId: string, entries: readonly AuthKeyWriteEntry[]): void;
  listAuthKeyIds(sessionId: string, keyType: string): string[];
  clearAuthState(sessionId: string): void;

  upsertWebhook(input: UpsertWebhookInput): WebhookConfig;
  getWebhook(sessionId: string): WebhookConfig | undefined;
  deleteWebhook(sessionId: string): boolean;
}
