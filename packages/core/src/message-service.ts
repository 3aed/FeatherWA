import {
  InvalidStateTransitionError,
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
}

/**
 * Validates outbound messages, enforces session ownership and connected state,
 * and delegates delivery to the configured WhatsAppProvider.
 */
export class MessageService {
  private readonly sessionManager: SessionManager;
  private readonly provider: WhatsAppProvider;
  private readonly eventBus: EventBus;
  private readonly logger: Logger;

  constructor(options: MessageServiceOptions) {
    this.sessionManager = options.sessionManager;
    this.provider = options.provider;
    this.eventBus = options.eventBus;
    this.logger = options.logger.child({ component: 'MessageService' });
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
    const receipt = await this.provider.sendMessage(sessionId, message);

    this.logger.debug({ sessionId, messageId: receipt.messageId }, 'Message dispatched');
    this.eventBus.emit({
      type: 'message.sent',
      sessionId,
      receipt,
      timestamp: Date.now(),
    });

    return receipt;
  }
}
