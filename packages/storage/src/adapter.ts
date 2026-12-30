import type {
  SessionRecord,
  SessionStatus,
  WebhookConfig,
  WebhookDeliveryRecord,
  WebhookDeliveryStats,
} from '@featherwa/shared';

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

export interface EnqueueWebhookDeliveryInput {
  readonly id: string;
  readonly sessionId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly payloadJson: string;
  readonly url: string;
  readonly secret: string;
  readonly nextAttemptAt: number;
}

export type IdempotencyRecordStatus = 'in_flight' | 'completed' | 'ambiguous_failure';

export interface IdempotencyRecord {
  readonly ownerId: string;
  readonly sessionId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly status: IdempotencyRecordStatus;
  readonly receiptJson?: string;
  readonly errorMessage?: string;
  readonly expiresAt: number;
  readonly createdAt: number;
  readonly updatedAt: number;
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

  enqueueWebhookDelivery(input: EnqueueWebhookDeliveryInput): WebhookDeliveryRecord;
  claimDueWebhookDeliveries(
    nowMs: number,
    limit: number,
    leaseMs?: number,
    excludedSessionIds?: readonly string[],
  ): WebhookDeliveryRecord[];
  getWebhookPendingCount(): number;
  markWebhookDelivered(id: string): void;
  scheduleWebhookRetry(
    id: string,
    attemptCount: number,
    nextAttemptAt: number,
    lastError: string,
  ): void;
  markWebhookDeadLetter(id: string, attemptCount: number, lastError: string): void;
  getWebhookStats(sessionId: string): WebhookDeliveryStats;
  listWebhookDeadLetters(sessionId: string, limit?: number): WebhookDeliveryRecord[];
  pruneWebhookDeliveries(olderThanMs: number): number;

  saveRetryMessage(
    sessionId: string,
    messageId: string,
    remoteJid: string,
    encryptedProto: Buffer,
    ttlMs: number,
    maxPerSession?: number,
  ): void;
  getRetryMessage(sessionId: string, messageId: string, nowMs?: number): Buffer | undefined;
  pruneRetryMessages(nowMs?: number): number;

  getIdempotencyRecord(
    ownerId: string,
    sessionId: string,
    idempotencyKey: string,
    nowMs?: number,
  ): IdempotencyRecord | undefined;
  insertIdempotencyInFlight(
    ownerId: string,
    sessionId: string,
    idempotencyKey: string,
    requestFingerprint: string,
    ttlMs: number,
  ): void;
  completeIdempotencyRecord(
    ownerId: string,
    sessionId: string,
    idempotencyKey: string,
    receiptJson: string,
  ): void;
  markIdempotencyAmbiguous(
    ownerId: string,
    sessionId: string,
    idempotencyKey: string,
    errorMessage: string,
  ): void;
  deleteIdempotencyRecord(ownerId: string, sessionId: string, idempotencyKey: string): void;
  pruneIdempotencyRecords(nowMs?: number): number;
}
