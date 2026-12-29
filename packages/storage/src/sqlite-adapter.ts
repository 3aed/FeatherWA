import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import {
  decryptAes256Gcm,
  encryptAes256Gcm,
  SessionAlreadyExistsError,
  SessionNotFoundError,
  type SessionRecord,
  type SessionStatus,
  type WebhookConfig,
  type WebhookDeliveryRecord,
  type WebhookDeliveryStats,
  type WebhookDeliveryStatus,
} from '@featherwa/shared';
import type {
  AuthKeyWriteEntry,
  CreateSessionInput,
  EnqueueWebhookDeliveryInput,
  StorageAdapter,
  UpdateSessionStatusExtra,
  UpsertWebhookInput,
} from './adapter.js';
import { runMigrations } from './migrations.js';

interface SessionRow {
  id: string;
  owner_id: string;
  label: string | null;
  status: string;
  jid: string | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

interface WebhookRow {
  session_id: string;
  url: string;
  secret: string;
  events_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

interface WebhookDeliveryRow {
  id: string;
  session_id: string;
  event_id: string;
  event_type: string;
  payload_json: string;
  url: string;
  secret: string;
  status: string;
  attempt_count: number;
  next_attempt_at: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

interface PreparedStatements {
  insertSession: StatementSync;
  getSession: StatementSync;
  listAllSessions: StatementSync;
  listOwnerSessions: StatementSync;
  updateSessionStatus: StatementSync;
  deleteSession: StatementSync;
  getAuthCreds: StatementSync;
  upsertAuthCreds: StatementSync;
  getAuthKey: StatementSync;
  upsertAuthKey: StatementSync;
  deleteAuthKey: StatementSync;
  listAuthKeyIds: StatementSync;
  deleteCredsBySession: StatementSync;
  deleteKeysBySession: StatementSync;
  upsertWebhook: StatementSync;
  getWebhook: StatementSync;
  deleteWebhook: StatementSync;
  insertWebhookDelivery: StatementSync;
  getDueWebhookDeliveries: StatementSync;
  claimWebhookDelivery: StatementSync;
  markWebhookDelivered: StatementSync;
  scheduleWebhookRetry: StatementSync;
  markWebhookDeadLetter: StatementSync;
  getWebhookDeliveryCounts: StatementSync;
  listWebhookDeadLetters: StatementSync;
  pruneWebhookDeliveries: StatementSync;
  ping: StatementSync;
}

const ENC_PREFIX = 'enc:v1:';

export class SqliteStorageAdapter implements StorageAdapter {
  private readonly dbPath: string;
  private readonly encryptionKey: Buffer | undefined;
  private db: DatabaseSync | null = null;
  private stmts: PreparedStatements | null = null;

  constructor(dbPath: string, encryptionKey?: Buffer) {
    this.dbPath = dbPath;
    this.encryptionKey = encryptionKey;
  }

  public init(): void {
    if (this.db !== null) {
      return;
    }
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }

    const db = new DatabaseSync(this.dbPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -4000;');
    db.exec('PRAGMA mmap_size = 0;');
    db.exec('PRAGMA wal_autocheckpoint = 1000;');

    runMigrations(db);

    this.db = db;
    this.stmts = {
      insertSession: db.prepare(`
        INSERT INTO sessions (id, owner_id, label, status, jid, last_error, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)
      `),
      getSession: db.prepare('SELECT * FROM sessions WHERE id = ?'),
      listAllSessions: db.prepare('SELECT * FROM sessions ORDER BY created_at DESC'),
      listOwnerSessions: db.prepare(
        'SELECT * FROM sessions WHERE owner_id = ? ORDER BY created_at DESC',
      ),
      updateSessionStatus: db.prepare(`
        UPDATE sessions
        SET status = ?,
            jid = COALESCE(?, jid),
            last_error = CASE WHEN ? = 1 THEN ? ELSE last_error END,
            updated_at = ?
        WHERE id = ?
      `),
      deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
      getAuthCreds: db.prepare('SELECT encrypted_blob FROM auth_creds WHERE session_id = ?'),
      upsertAuthCreds: db.prepare(`
        INSERT INTO auth_creds (session_id, encrypted_blob, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          encrypted_blob = excluded.encrypted_blob,
          updated_at = excluded.updated_at
      `),
      getAuthKey: db.prepare(
        'SELECT encrypted_blob FROM auth_keys WHERE session_id = ? AND key_type = ? AND key_id = ?',
      ),
      upsertAuthKey: db.prepare(`
        INSERT INTO auth_keys (session_id, key_type, key_id, encrypted_blob, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(session_id, key_type, key_id) DO UPDATE SET
          encrypted_blob = excluded.encrypted_blob,
          updated_at = excluded.updated_at
      `),
      deleteAuthKey: db.prepare(
        'DELETE FROM auth_keys WHERE session_id = ? AND key_type = ? AND key_id = ?',
      ),
      listAuthKeyIds: db.prepare(
        'SELECT key_id FROM auth_keys WHERE session_id = ? AND key_type = ? ORDER BY key_id ASC',
      ),
      deleteCredsBySession: db.prepare('DELETE FROM auth_creds WHERE session_id = ?'),
      deleteKeysBySession: db.prepare('DELETE FROM auth_keys WHERE session_id = ?'),
      upsertWebhook: db.prepare(`
        INSERT INTO webhooks (session_id, url, secret, events_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          url = excluded.url,
          secret = excluded.secret,
          events_json = excluded.events_json,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `),
      getWebhook: db.prepare('SELECT * FROM webhooks WHERE session_id = ?'),
      deleteWebhook: db.prepare('DELETE FROM webhooks WHERE session_id = ?'),
      insertWebhookDelivery: db.prepare(`
        INSERT INTO webhook_deliveries (
          id, session_id, event_id, event_type, payload_json, url, secret,
          status, attempt_count, next_attempt_at, last_error, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, ?, ?)
      `),
      getDueWebhookDeliveries: db.prepare(`
        SELECT * FROM webhook_deliveries
        WHERE (status = 'pending' AND next_attempt_at <= ?)
           OR (status = 'processing' AND updated_at <= ?)
        ORDER BY next_attempt_at ASC
        LIMIT ?
      `),
      claimWebhookDelivery: db.prepare(`
        UPDATE webhook_deliveries
        SET status = 'processing', updated_at = ?
        WHERE id = ?
      `),
      markWebhookDelivered: db.prepare(`
        UPDATE webhook_deliveries
        SET status = 'delivered', last_error = NULL, updated_at = ?
        WHERE id = ?
      `),
      scheduleWebhookRetry: db.prepare(`
        UPDATE webhook_deliveries
        SET status = 'pending', attempt_count = ?, next_attempt_at = ?, last_error = ?, updated_at = ?
        WHERE id = ?
      `),
      markWebhookDeadLetter: db.prepare(`
        UPDATE webhook_deliveries
        SET status = 'dead_letter', attempt_count = ?, last_error = ?, updated_at = ?
        WHERE id = ?
      `),
      getWebhookDeliveryCounts: db.prepare(`
        SELECT status, COUNT(*) AS cnt
        FROM webhook_deliveries
        WHERE session_id = ?
        GROUP BY status
      `),
      listWebhookDeadLetters: db.prepare(`
        SELECT * FROM webhook_deliveries
        WHERE session_id = ? AND status = 'dead_letter'
        ORDER BY updated_at DESC
        LIMIT ?
      `),
      pruneWebhookDeliveries: db.prepare(`
        DELETE FROM webhook_deliveries
        WHERE status IN ('delivered', 'dead_letter') AND updated_at < ?
      `),
      ping: db.prepare('SELECT 1 AS ok'),
    };
  }

  public close(): void {
    if (this.db === null) {
      return;
    }
    try {
      if (this.dbPath !== ':memory:') {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } finally {
      this.db.close();
      this.db = null;
      this.stmts = null;
    }
  }

  public ping(): boolean {
    if (this.stmts === null) {
      return false;
    }
    try {
      const row = this.stmts.ping.get() as { ok: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  public getJournalMode(): string | undefined {
    if (this.db === null) {
      return undefined;
    }
    const row = this.db.prepare('PRAGMA journal_mode').get() as
      { journal_mode: string } | undefined;
    return row?.journal_mode;
  }

  private requireReady(): { db: DatabaseSync; stmts: PreparedStatements } {
    if (this.db === null || this.stmts === null) {
      throw new Error('SqliteStorageAdapter not initialized. Call init() first.');
    }
    return { db: this.db, stmts: this.stmts };
  }

  public createSession(input: CreateSessionInput): SessionRecord {
    const { stmts } = this.requireReady();
    const existing = this.getSession(input.id);
    if (existing !== undefined) {
      throw new SessionAlreadyExistsError(input.id);
    }
    const now = Date.now();
    stmts.insertSession.run(input.id, input.ownerId, input.label ?? null, input.status, now, now);
    const created = this.getSession(input.id);
    if (created === undefined) {
      throw new Error(`Failed to read back created session "${input.id}"`);
    }
    return created;
  }

  public getSession(sessionId: string): SessionRecord | undefined {
    const { stmts } = this.requireReady();
    const row = stmts.getSession.get(sessionId) as SessionRow | undefined;
    return row !== undefined ? mapSessionRow(row) : undefined;
  }

  public listSessions(ownerId?: string): SessionRecord[] {
    const { stmts } = this.requireReady();
    const rows = (ownerId !== undefined
      ? stmts.listOwnerSessions.all(ownerId)
      : stmts.listAllSessions.all()) as unknown as SessionRow[];
    return rows.map(mapSessionRow);
  }

  public updateSessionStatus(
    sessionId: string,
    status: SessionStatus,
    extra: UpdateSessionStatusExtra = {},
  ): void {
    const { stmts } = this.requireReady();
    const updateErrorFlag = extra.lastError !== undefined ? 1 : 0;
    const result = stmts.updateSessionStatus.run(
      status,
      extra.jid ?? null,
      updateErrorFlag,
      extra.lastError ?? null,
      Date.now(),
      sessionId,
    );
    if (result.changes === 0) {
      throw new SessionNotFoundError(sessionId);
    }
  }

  public deleteSession(sessionId: string): boolean {
    const { stmts } = this.requireReady();
    const result = stmts.deleteSession.run(sessionId);
    return Number(result.changes) > 0;
  }

  public getAuthCreds(sessionId: string): Buffer | undefined {
    const { stmts } = this.requireReady();
    const row = stmts.getAuthCreds.get(sessionId) as { encrypted_blob: Uint8Array } | undefined;
    return row !== undefined ? Buffer.from(row.encrypted_blob) : undefined;
  }

  public setAuthCreds(sessionId: string, encryptedBlob: Buffer): void {
    const { db, stmts } = this.requireReady();
    db.exec('BEGIN IMMEDIATE');
    try {
      stmts.upsertAuthCreds.run(sessionId, encryptedBlob, Date.now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  public getAuthKeys(
    sessionId: string,
    keyType: string,
    ids: readonly string[],
  ): Map<string, Buffer> {
    const { stmts } = this.requireReady();
    const result = new Map<string, Buffer>();
    for (const id of ids) {
      const row = stmts.getAuthKey.get(sessionId, keyType, id) as
        { encrypted_blob: Uint8Array } | undefined;
      if (row !== undefined) {
        result.set(id, Buffer.from(row.encrypted_blob));
      }
    }
    return result;
  }

  public setAuthKeys(sessionId: string, entries: readonly AuthKeyWriteEntry[]): void {
    if (entries.length === 0) {
      return;
    }
    const { db, stmts } = this.requireReady();
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of entries) {
        if (entry.encryptedBlob === null) {
          stmts.deleteAuthKey.run(sessionId, entry.keyType, entry.keyId);
        } else {
          stmts.upsertAuthKey.run(sessionId, entry.keyType, entry.keyId, entry.encryptedBlob, now);
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  public listAuthKeyIds(sessionId: string, keyType: string): string[] {
    const { stmts } = this.requireReady();
    const rows = stmts.listAuthKeyIds.all(sessionId, keyType) as Array<{ key_id: string }>;
    return rows.map((r) => r.key_id);
  }

  public clearAuthState(sessionId: string): void {
    const { db, stmts } = this.requireReady();
    db.exec('BEGIN IMMEDIATE');
    try {
      stmts.deleteCredsBySession.run(sessionId);
      stmts.deleteKeysBySession.run(sessionId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  public upsertWebhook(input: UpsertWebhookInput): WebhookConfig {
    const { stmts } = this.requireReady();
    const now = Date.now();
    const storedSecret = this.protectField(input.secret, `webhook-secret:${input.sessionId}`);
    stmts.upsertWebhook.run(
      input.sessionId,
      input.url,
      storedSecret,
      JSON.stringify(input.events),
      input.enabled ? 1 : 0,
      now,
      now,
    );
    const saved = this.getWebhook(input.sessionId);
    if (saved === undefined) {
      throw new Error(`Failed to read back webhook for session "${input.sessionId}"`);
    }
    return saved;
  }

  public getWebhook(sessionId: string): WebhookConfig | undefined {
    const { stmts } = this.requireReady();
    const row = stmts.getWebhook.get(sessionId) as WebhookRow | undefined;
    if (row === undefined) return undefined;
    return {
      sessionId: row.session_id,
      url: row.url,
      secret: this.unprotectField(row.secret, `webhook-secret:${row.session_id}`),
      events: JSON.parse(row.events_json) as string[],
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public deleteWebhook(sessionId: string): boolean {
    const { stmts } = this.requireReady();
    const result = stmts.deleteWebhook.run(sessionId);
    return Number(result.changes) > 0;
  }

  public enqueueWebhookDelivery(input: EnqueueWebhookDeliveryInput): WebhookDeliveryRecord {
    const { stmts } = this.requireReady();
    const now = Date.now();
    const storedPayload = this.protectField(input.payloadJson, `webhook-payload:${input.id}`);
    const storedSecret = this.protectField(input.secret, `webhook-delivery-secret:${input.id}`);
    stmts.insertWebhookDelivery.run(
      input.id,
      input.sessionId,
      input.eventId,
      input.eventType,
      storedPayload,
      input.url,
      storedSecret,
      input.nextAttemptAt,
      now,
      now,
    );
    return {
      id: input.id,
      sessionId: input.sessionId,
      eventId: input.eventId,
      eventType: input.eventType,
      payloadJson: input.payloadJson,
      url: input.url,
      secret: input.secret,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: input.nextAttemptAt,
      createdAt: now,
      updatedAt: now,
    };
  }

  public claimDueWebhookDeliveries(
    nowMs: number,
    limit: number,
    leaseMs = 60_000,
  ): WebhookDeliveryRecord[] {
    const { db, stmts } = this.requireReady();
    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = stmts.getDueWebhookDeliveries.all(
        nowMs,
        nowMs - leaseMs,
        limit,
      ) as unknown as WebhookDeliveryRow[];
      for (const row of rows) {
        stmts.claimWebhookDelivery.run(nowMs, row.id);
      }
      db.exec('COMMIT');
      return rows.map((row) => ({
        ...this.mapDeliveryRow(row),
        status: 'processing' as const,
        updatedAt: nowMs,
      }));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  public markWebhookDelivered(id: string): void {
    const { stmts } = this.requireReady();
    stmts.markWebhookDelivered.run(Date.now(), id);
  }

  public scheduleWebhookRetry(
    id: string,
    attemptCount: number,
    nextAttemptAt: number,
    lastError: string,
  ): void {
    const { stmts } = this.requireReady();
    stmts.scheduleWebhookRetry.run(attemptCount, nextAttemptAt, lastError, Date.now(), id);
  }

  public markWebhookDeadLetter(id: string, attemptCount: number, lastError: string): void {
    const { stmts } = this.requireReady();
    stmts.markWebhookDeadLetter.run(attemptCount, lastError, Date.now(), id);
  }

  public getWebhookStats(sessionId: string): WebhookDeliveryStats {
    const { stmts } = this.requireReady();
    const rows = stmts.getWebhookDeliveryCounts.all(sessionId) as Array<{
      status: string;
      cnt: number;
    }>;
    let pending = 0;
    let delivered = 0;
    let deadLetter = 0;
    for (const row of rows) {
      if (row.status === 'pending' || row.status === 'processing') pending += row.cnt;
      else if (row.status === 'delivered') delivered = row.cnt;
      else if (row.status === 'dead_letter') deadLetter = row.cnt;
    }
    return { sessionId, pending, delivered, deadLetter };
  }

  public listWebhookDeadLetters(sessionId: string, limit = 50): WebhookDeliveryRecord[] {
    const { stmts } = this.requireReady();
    const rows = stmts.listWebhookDeadLetters.all(
      sessionId,
      limit,
    ) as unknown as WebhookDeliveryRow[];
    return rows.map((row) => this.mapDeliveryRow(row));
  }

  public pruneWebhookDeliveries(olderThanMs: number): number {
    const { stmts } = this.requireReady();
    const result = stmts.pruneWebhookDeliveries.run(olderThanMs);
    return Number(result.changes);
  }

  private protectField(value: string, aad: string): string {
    if (this.encryptionKey === undefined) {
      return value;
    }
    const encrypted = encryptAes256Gcm(value, this.encryptionKey, aad);
    return `${ENC_PREFIX}${encrypted.toString('base64')}`;
  }

  private unprotectField(stored: string, aad: string): string {
    if (!stored.startsWith(ENC_PREFIX)) {
      return stored;
    }
    if (this.encryptionKey === undefined) {
      throw new Error('Encrypted SQLite field encountered without encryptionKey configured');
    }
    const raw = Buffer.from(stored.slice(ENC_PREFIX.length), 'base64');
    return decryptAes256Gcm(raw, this.encryptionKey, aad).toString('utf8');
  }

  private mapDeliveryRow(row: WebhookDeliveryRow): WebhookDeliveryRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      eventId: row.event_id,
      eventType: row.event_type,
      payloadJson: this.unprotectField(row.payload_json, `webhook-payload:${row.id}`),
      url: row.url,
      secret: this.unprotectField(row.secret, `webhook-delivery-secret:${row.id}`),
      status: row.status as WebhookDeliveryStatus,
      attemptCount: row.attempt_count,
      nextAttemptAt: row.next_attempt_at,
      ...(row.last_error !== null ? { lastError: row.last_error } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

function mapSessionRow(row: SessionRow): SessionRecord {
  const base: SessionRecord = {
    id: row.id,
    ownerId: row.owner_id,
    status: row.status as SessionStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  return {
    ...base,
    ...(row.label !== null ? { label: row.label } : {}),
    ...(row.jid !== null ? { jid: row.jid } : {}),
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
  };
}
