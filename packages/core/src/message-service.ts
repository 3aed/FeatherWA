import {
  BoundedLruCache,
  InvalidStateTransitionError,
  RateLimitError,
  sendMessageSchema,
  ValidationError,
  type Logger,
  type MessageReceipt,
  type OutboundMessage,
} from '@featherwa/shared';
import type { EventBus } from './event-bus.js';
import type { WhatsAppProvider } from './provider.js';
import type { SessionManager } from './session-manager.js';

export interface MessageServiceOptions {
  readonly sessionManager: SessionManager;
  readonly provider: WhatsAppProvider;
  readonly eventBus: EventBus;
  readonly logger: Logger;
  readonly maxConcurrentPerSession?: number;
}

/**
 * Validates outbound messages, enforces session ownership, connected state,
 * and bounded per-session concurrency before delegating to WhatsAppProvider.
 */
export class MessageService {
  private readonly sessionManager: SessionManager;
  private readonly provider: WhatsAppProvider;
  private readonly eventBus: EventBus;
  private readonly logger: Logger;
  private readonly maxConcurrentPerSession: number;
  private readonly inFlightBySession = new Map<string, number>();
  private readonly idempotencyCache = new BoundedLruCache<string, MessageReceipt>(
    2_048,
    5 * 60_000,
  );

  constructor(options: MessageServiceOptions) {
    this.sessionManager = options.sessionManager;
    this.provider = options.provider;
    this.eventBus = options.eventBus;
    this.logger = options.logger.child({ component: 'MessageService' });
    this.maxConcurrentPerSession = options.maxConcurrentPerSession ?? 5;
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
    if (message.idempotencyKey !== undefined) {
      const cacheKey = `${sessionId}:${message.idempotencyKey}`;
      const existing = this.idempotencyCache.get(cacheKey);
      if (existing !== undefined) {
        return existing;
      }
    }

    const active = this.inFlightBySession.get(sessionId) ?? 0;
    if (active >= this.maxConcurrentPerSession) {
      throw new RateLimitError(
        `Session "${sessionId}" exceeded max concurrent outbound operations (${this.maxConcurrentPerSession})`,
      );
    }

    this.inFlightBySession.set(sessionId, active + 1);
    try {
      const receipt = await this.provider.sendMessage(sessionId, message);
      if (message.idempotencyKey !== undefined) {
        this.idempotencyCache.set(`${sessionId}:${message.idempotencyKey}`, receipt);
      }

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
