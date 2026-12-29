import {
  BoundedLruCache,
  ConcurrencyError,
  ProviderError,
  RateLimitError,
  SessionNotFoundError,
  SessionOwnershipError,
  type Logger,
  type ProviderEvent,
  type QrCodeSnapshot,
  type SessionPublicInfo,
  type SessionRecord,
  type SessionStatus,
} from '@featherwa/shared';
import type { StorageAdapter } from '@featherwa/storage';
import type { EventBus } from './event-bus.js';
import type { ConnectionLifecycleManager } from './lifecycle.js';
import type { WhatsAppProvider } from './provider.js';
import type { SessionCountProvider } from './resource-monitor.js';

export interface SessionManagerOptions {
  readonly storage: StorageAdapter;
  readonly provider: WhatsAppProvider;
  readonly lifecycle: ConnectionLifecycleManager;
  readonly eventBus: EventBus;
  readonly logger: Logger;
  readonly maxSessions: number;
}

/**
 * Coordinates multi-session lifecycle, ownership authorization, concurrency locking,
 * and deterministic cleanup.
 */
export class SessionManager implements SessionCountProvider {
  private readonly storage: StorageAdapter;
  private readonly provider: WhatsAppProvider;
  private readonly lifecycle: ConnectionLifecycleManager;
  private readonly eventBus: EventBus;
  private readonly logger: Logger;
  private readonly maxSessions: number;
  private readonly unsubscribeProvider: () => void;
  private readonly qrCache: BoundedLruCache<string, QrCodeSnapshot>;
  private readonly lastQrRefreshAt = new Map<string, number>();

  constructor(options: SessionManagerOptions) {
    this.storage = options.storage;
    this.provider = options.provider;
    this.lifecycle = options.lifecycle;
    this.eventBus = options.eventBus;
    this.logger = options.logger.child({ component: 'SessionManager' });
    this.maxSessions = options.maxSessions;
    this.qrCache = new BoundedLruCache<string, QrCodeSnapshot>(
      Math.max(10, options.maxSessions),
      60_000,
    );

    this.unsubscribeProvider = this.provider.onEvent((event) => {
      this.handleProviderEvent(event);
    });
  }

  public createSession(id: string, ownerId: string, label?: string): SessionPublicInfo {
    const existingCount = this.storage.listSessions().length;
    if (existingCount >= this.maxSessions) {
      throw new RateLimitError(`Maximum session limit (${this.maxSessions}) reached`);
    }

    const record = this.storage.createSession({
      id,
      ownerId,
      ...(label !== undefined ? { label } : {}),
      status: 'created',
    });

    this.logger.info({ sessionId: id, ownerId }, 'Session created');
    return toPublicInfo(record);
  }

  public getSession(id: string, ownerId: string): SessionPublicInfo {
    const record = this.requireOwnedSession(id, ownerId);
    return toPublicInfo(record);
  }

  public listSessions(ownerId: string): SessionPublicInfo[] {
    return this.storage.listSessions(ownerId).map(toPublicInfo);
  }

  public async connectSession(id: string, ownerId: string): Promise<SessionPublicInfo> {
    const record = this.requireOwnedSession(id, ownerId);
    if (record.status === 'connected' && this.provider.isConnected(id)) {
      return toPublicInfo(record);
    }
    if (!this.lifecycle.tryAcquireLock(id)) {
      throw new ConcurrencyError(`Session "${id}" has an operation in progress`);
    }

    try {
      if (record.status !== 'connecting') {
        this.transitionStatus(record, 'connecting');
      }
      await this.provider.connect(id);
      const updated = this.requireOwnedSession(id, ownerId);
      return toPublicInfo(updated);
    } catch (err) {
      const current = this.storage.getSession(id);
      if (current !== undefined && this.lifecycle.canTransition(current.status, 'failed')) {
        const message = err instanceof Error ? err.message : String(err);
        this.transitionStatus(current, 'failed', { lastError: message });
      }
      throw err;
    } finally {
      this.lifecycle.releaseLock(id);
    }
  }

  public async disconnectSession(id: string, ownerId: string): Promise<SessionPublicInfo> {
    const record = this.requireOwnedSession(id, ownerId);
    if (record.status === 'disconnected' || record.status === 'logged_out') {
      this.lifecycle.resetAttempts(id);
      await this.provider.disconnect(id);
      return toPublicInfo(record);
    }
    if (!this.lifecycle.tryAcquireLock(id)) {
      throw new ConcurrencyError(`Session "${id}" has an operation in progress`);
    }

    try {
      this.lifecycle.resetAttempts(id);
      await this.provider.disconnect(id);
      this.transitionStatus(record, 'disconnected', { lastError: null });
      const updated = this.requireOwnedSession(id, ownerId);
      return toPublicInfo(updated);
    } finally {
      this.lifecycle.releaseLock(id);
    }
  }

  /**
   * Safely recovers sessions that were active prior to process restart using
   * bounded startup concurrency. Never restores disconnected, logged_out, created, or failed sessions.
   */
  public async recoverPersistedSessions(concurrency = 3): Promise<void> {
    const eligible = this.storage
      .listSessions()
      .filter(
        (s) => s.status === 'connected' || s.status === 'connecting' || s.status === 'reconnecting',
      );
    if (eligible.length === 0) {
      return;
    }

    const workerCount = Math.max(1, Math.min(concurrency, eligible.length));
    let cursor = 0;

    const runWorker = async (): Promise<void> => {
      while (cursor < eligible.length) {
        const session = eligible[cursor];
        cursor += 1;
        if (session === undefined) break;
        try {
          if (session.status === 'connected') {
            this.transitionStatus(session, 'reconnecting', {
              lastError: 'Recovering session after restart',
            });
          }
          await this.connectSession(session.id, session.ownerId);
        } catch (err) {
          this.logger.warn({ err, sessionId: session.id }, 'Failed to recover persisted session');
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }

  public getSessionQr(id: string, ownerId: string): QrCodeSnapshot | undefined {
    const record = this.requireOwnedSession(id, ownerId);
    const snapshot = this.qrCache.get(id);
    if (snapshot !== undefined && Date.now() >= snapshot.expiresAt) {
      this.qrCache.delete(id);
    } else if (snapshot !== undefined) {
      return snapshot;
    }

    // Controlled reconnect if session is stuck in awaiting_qr with an expired/missing QR
    if (record.status === 'awaiting_qr' && !this.provider.isConnected(id)) {
      const lastRefresh = this.lastQrRefreshAt.get(id) ?? 0;
      if (Date.now() - lastRefresh >= 10_000) {
        this.lastQrRefreshAt.set(id, Date.now());
        void this.reconnectForFreshQr(id);
      }
    }
    return undefined;
  }

  private async reconnectForFreshQr(sessionId: string): Promise<void> {
    if (!this.lifecycle.tryAcquireLock(sessionId)) {
      return;
    }
    try {
      const current = this.storage.getSession(sessionId);
      if (
        current === undefined ||
        current.status !== 'awaiting_qr' ||
        this.provider.isConnected(sessionId)
      ) {
        return;
      }
      this.logger.info({ sessionId }, 'Refreshing expired QR via controlled reconnect');
      await this.provider.disconnect(sessionId);
      this.transitionStatus(current, 'connecting', { lastError: null });
      await this.provider.connect(sessionId);
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Controlled QR refresh failed');
    } finally {
      this.lifecycle.releaseLock(sessionId);
    }
  }

  public async requestPairingCode(
    id: string,
    ownerId: string,
    phoneNumber: string,
  ): Promise<string> {
    this.requireOwnedSession(id, ownerId);
    if (this.provider.requestPairingCode === undefined) {
      throw new ProviderError('Active provider does not support pairing codes');
    }
    return this.provider.requestPairingCode(id, phoneNumber);
  }

  public async logoutSession(id: string, ownerId: string): Promise<SessionPublicInfo> {
    const record = this.requireOwnedSession(id, ownerId);
    if (record.status === 'logged_out') {
      this.qrCache.delete(id);
      this.lifecycle.resetAttempts(id);
      return toPublicInfo(record);
    }
    if (!this.lifecycle.tryAcquireLock(id)) {
      throw new ConcurrencyError(`Session "${id}" has an operation in progress`);
    }

    try {
      this.qrCache.delete(id);
      this.lifecycle.resetAttempts(id);
      await this.provider.logout(id);
      this.transitionStatus(record, 'logged_out', { lastError: null });
      const updated = this.requireOwnedSession(id, ownerId);
      return toPublicInfo(updated);
    } finally {
      this.lifecycle.releaseLock(id);
    }
  }

  public async deleteSession(id: string, ownerId: string): Promise<void> {
    this.requireOwnedSession(id, ownerId);
    if (!this.lifecycle.tryAcquireLock(id)) {
      throw new ConcurrencyError(`Session "${id}" has an operation in progress`);
    }

    try {
      this.qrCache.delete(id);
      this.lifecycle.resetAttempts(id);
      await this.provider.disconnect(id);
      this.storage.deleteSession(id);
      this.logger.info({ sessionId: id, ownerId }, 'Session deleted');
    } finally {
      this.lifecycle.releaseLock(id);
    }
  }

  public requireOwnedSession(id: string, ownerId: string): SessionRecord {
    const record = this.storage.getSession(id);
    if (record === undefined) {
      throw new SessionNotFoundError(id);
    }
    if (record.ownerId !== ownerId) {
      throw new SessionOwnershipError(id);
    }
    return record;
  }

  public getCounts(): { activeSessions: number; connectedSessions: number } {
    const all = this.storage.listSessions();
    let connectedSessions = 0;
    for (const s of all) {
      if (s.status === 'connected') {
        connectedSessions += 1;
      }
    }
    return {
      activeSessions: all.length,
      connectedSessions,
    };
  }

  public async shutdown(): Promise<void> {
    this.unsubscribeProvider();
    this.qrCache.clear();
    this.lastQrRefreshAt.clear();
    this.lifecycle.dispose();
    await this.provider.dispose();
  }

  private handleProviderEvent(event: ProviderEvent): void {
    const session = this.storage.getSession(event.sessionId);
    if (session === undefined) {
      return;
    }

    if (event.type === 'session.qr') {
      if (session.status === 'disconnected' || session.status === 'logged_out') {
        return;
      }
      this.qrCache.set(event.sessionId, {
        sessionId: event.sessionId,
        qr: event.qr,
        expiresAt: event.expiresAt,
      });
      if (
        session.status !== 'awaiting_qr' &&
        this.lifecycle.canTransition(session.status, 'awaiting_qr')
      ) {
        this.transitionStatus(session, 'awaiting_qr');
      }
      this.eventBus.emit(event);
      return;
    }

    if (event.type === 'session.status') {
      if (
        (session.status === 'disconnected' || session.status === 'logged_out') &&
        event.status === 'reconnecting'
      ) {
        return;
      }
      if (event.status === 'connected') {
        this.qrCache.delete(session.id);
        this.lifecycle.resetAttempts(session.id);
        this.transitionStatus(session, 'connected', { lastError: null });
      } else if (event.status === 'logged_out') {
        this.qrCache.delete(session.id);
        this.lifecycle.resetAttempts(session.id);
        this.transitionStatus(session, 'logged_out', {
          ...(event.reason !== undefined ? { lastError: event.reason } : {}),
        });
      } else if (event.status === 'reconnecting') {
        this.transitionStatus(session, 'reconnecting', {
          ...(event.reason !== undefined ? { lastError: event.reason } : {}),
        });
        const scheduled = this.lifecycle.scheduleReconnect(session.id, () => {
          void this.reconnectInternal(session.id);
        });
        if (!scheduled) {
          const latest = this.storage.getSession(session.id);
          if (latest !== undefined && this.lifecycle.canTransition(latest.status, 'failed')) {
            this.transitionStatus(latest, 'failed', {
              lastError: 'Max reconnect attempts exceeded',
            });
          }
        }
      } else if (this.lifecycle.canTransition(session.status, event.status)) {
        this.transitionStatus(session, event.status, {
          ...(event.reason !== undefined ? { lastError: event.reason } : {}),
        });
      }
      return;
    }

    this.eventBus.emit(event);
  }

  private async reconnectInternal(sessionId: string): Promise<void> {
    const current = this.storage.getSession(sessionId);
    if (current === undefined || current.status !== 'reconnecting') {
      return;
    }
    if (!this.lifecycle.tryAcquireLock(sessionId)) {
      return;
    }
    try {
      this.transitionStatus(current, 'connecting');
      await this.provider.connect(sessionId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn({ err, sessionId }, 'Reconnect attempt failed');
      const latest = this.storage.getSession(sessionId);
      if (latest !== undefined && this.lifecycle.canTransition(latest.status, 'failed')) {
        this.transitionStatus(latest, 'failed', { lastError: message });
      }
    } finally {
      this.lifecycle.releaseLock(sessionId);
    }
  }

  private transitionStatus(
    record: SessionRecord,
    next: SessionStatus,
    extra?: { jid?: string; lastError?: string | null },
  ): void {
    this.lifecycle.assertTransition(record.id, record.status, next);
    this.storage.updateSessionStatus(record.id, next, extra);
    if (record.status !== next) {
      this.eventBus.emit({
        type: 'session.status',
        sessionId: record.id,
        status: next,
        previousStatus: record.status,
        ...(extra?.lastError !== undefined && extra.lastError !== null
          ? { reason: extra.lastError }
          : {}),
        timestamp: Date.now(),
      });
    }
  }
}

function toPublicInfo(record: SessionRecord): SessionPublicInfo {
  return {
    id: record.id,
    ownerId: record.ownerId,
    ...(record.label !== undefined ? { label: record.label } : {}),
    status: record.status,
    ...(record.jid !== undefined ? { jid: record.jid } : {}),
    ...(record.lastError !== undefined ? { lastError: record.lastError } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
