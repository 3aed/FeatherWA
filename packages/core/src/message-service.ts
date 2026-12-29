import { createHash } from 'node:crypto';
import {
  FeatherWAError,
  InvalidStateTransitionError,
  ProviderError,
  RateLimitError,
  sendMessageSchema,
  ValidationError,
  type Logger,
  type MessageReceipt,
  type OutboundMessage,
} from '@featherwa/shared';
import type { StorageAdapter } from '@featherwa/storage';
import type { EventBus } from './event-bus.js';
import type { WhatsAppProvider } from './provider.js';
import type { SessionManager } from './session-manager.js';

export interface MessageServiceOptions {
  readonly sessionManager: SessionManager;
  readonly provider: WhatsAppProvider;
  readonly eventBus: EventBus;
  readonly logger: Logger;
  readonly storage?: StorageAdapter;
  readonly maxConcurrentPerSession?: number;
  readonly idempotencyTtlMs?: number;
}

interface InFlightEntry {
  readonly fingerprint: string;
  readonly promise: Promise<MessageReceipt>;
}

/**
 * Validates outbound messages, enforces session ownership, connected state,
 * bounded per-session concurrency, and durable SQLite-backed idempotency.
 *
 * Note: Guarantees at-most-once dispatch per idempotencyKey within FeatherWA
 * for completed/ambiguous records, but cannot guarantee exactly-once external
 * delivery if a network failure occurs after WhatsApp accepts the frame.
 */
export class MessageService {
  private readonly sessionManager: SessionManager;
  private readonly provider: WhatsAppProvider;
  private readonly eventBus: EventBus;
  private readonly logger: Logger;
  private readonly storage: StorageAdapter | undefined;
  private readonly maxConcurrentPerSession: number;
  private readonly idempotencyTtlMs: number;
  private readonly inFlightBySession = new Map<string, number>();
  private readonly inFlightByKey = new Map<string, InFlightEntry>();

  constructor(options: MessageServiceOptions) {
    this.sessionManager = options.sessionManager;
    this.provider = options.provider;
    this.eventBus = options.eventBus;
    this.logger = options.logger.child({ component: 'MessageService' });
    this.storage = options.storage;
    this.maxConcurrentPerSession = options.maxConcurrentPerSession ?? 5;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 24 * 60 * 60_000;
  }

  public async sendMessage(
    sessionId: string,
    ownerId: string,
    rawInput: unknown,
  ): Promise<MessageReceipt> {
    const parsed = sendMessageSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError('Invalid message payload', {
        issues: parsed.error.issues,
      });
    }

    const session = this.sessionManager.requireOwnedSession(sessionId, ownerId);
    if (session.status !== 'connected') {
      throw new InvalidStateTransitionError(sessionId, session.status, 'connected');
    }

    const message: OutboundMessage = parsed.data;
    const idempotencyKey = message.idempotencyKey;

    if (idempotencyKey === undefined) {
      return this.executeSend(sessionId, message);
    }

    const fingerprint = computeMessageFingerprint(message);
    const compositeKey = `${ownerId}:${sessionId}:${idempotencyKey}`;

    // 1. Check active in-flight promise synchronously before any await
    const inFlight = this.inFlightByKey.get(compositeKey);
    if (inFlight !== undefined) {
      if (inFlight.fingerprint !== fingerprint) {
        throw new FeatherWAError(
          'Idempotency key reused with a different request payload',
          'IDEMPOTENCY_CONFLICT',
          409,
        );
      }
      return inFlight.promise;
    }

    // 2. Check durable SQLite idempotency store
    if (this.storage !== undefined) {
      const existing = this.storage.getIdempotencyRecord(ownerId, sessionId, idempotencyKey);
      if (existing !== undefined) {
        if (existing.requestFingerprint !== fingerprint) {
          throw new FeatherWAError(
            'Idempotency key reused with a different request payload',
            'IDEMPOTENCY_CONFLICT',
            409,
          );
        }
        if (existing.status === 'completed' && existing.receiptJson !== undefined) {
          return JSON.parse(existing.receiptJson) as MessageReceipt;
        }
        throw new FeatherWAError(
          'Previous send attempt outcome is ambiguous or incomplete; do not auto-resend with the same idempotencyKey',
          'AMBIGUOUS_SEND_STATE',
          409,
        );
      }

      this.storage.insertIdempotencyInFlight(
        ownerId,
        sessionId,
        idempotencyKey,
        fingerprint,
        this.idempotencyTtlMs,
      );
    }

    // 3. Register in-flight promise synchronously before awaiting provider
    const sendPromise = this.runIdempotentSend(
      ownerId,
      sessionId,
      idempotencyKey,
      compositeKey,
      message,
    );
    this.inFlightByKey.set(compositeKey, { fingerprint, promise: sendPromise });
    return sendPromise;
  }

  private async runIdempotentSend(
    ownerId: string,
    sessionId: string,
    idempotencyKey: string,
    compositeKey: string,
    message: OutboundMessage,
  ): Promise<MessageReceipt> {
    try {
      const receipt = await this.executeSend(sessionId, message);
      this.storage?.completeIdempotencyRecord(
        ownerId,
        sessionId,
        idempotencyKey,
        JSON.stringify(receipt),
      );
      return receipt;
    } catch (err) {
      if (this.storage !== undefined) {
        if (isDefinitivePreSendFailure(err)) {
          this.storage.deleteIdempotencyRecord(ownerId, sessionId, idempotencyKey);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          this.storage.markIdempotencyAmbiguous(ownerId, sessionId, idempotencyKey, msg);
        }
      }
      throw err;
    } finally {
      this.inFlightByKey.delete(compositeKey);
    }
  }

  private async executeSend(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    const active = this.inFlightBySession.get(sessionId) ?? 0;
    if (active >= this.maxConcurrentPerSession) {
      throw new RateLimitError(
        `Session "${sessionId}" exceeded max concurrent outbound operations (${this.maxConcurrentPerSession})`,
      );
    }

    this.inFlightBySession.set(sessionId, active + 1);
    try {
      const receipt = await this.provider.sendMessage(sessionId, message);

      this.logger.debug({ sessionId, messageId: receipt.messageId }, 'Message dispatched');
      this.eventBus.emit({
        type: 'message.sent',
        sessionId,
        receipt,
        timestamp: Date.now(),
      });

      return receipt;
    } finally {
      const remaining = (this.inFlightBySession.get(sessionId) ?? 1) - 1;
      if (remaining <= 0) {
        this.inFlightBySession.delete(sessionId);
      } else {
        this.inFlightBySession.set(sessionId, remaining);
      }
    }
  }
}

function computeMessageFingerprint(message: OutboundMessage): string {
  const { idempotencyKey: _ignored, ...rest } = message;
  const canonical: Record<string, unknown> = {};
  for (const key of Object.keys(rest).sort()) {
    canonical[key] = (rest as Record<string, unknown>)[key];
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function isDefinitivePreSendFailure(err: unknown): boolean {
  if (
    err instanceof ValidationError ||
    err instanceof InvalidStateTransitionError ||
    err instanceof RateLimitError
  ) {
    return true;
  }
  if (err instanceof ProviderError && err.message.includes('has no active socket')) {
    return true;
  }
  return false;
}
