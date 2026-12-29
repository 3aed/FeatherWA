export const SESSION_STATUSES = [
  'created',
  'connecting',
  'awaiting_qr',
  'connected',
  'reconnecting',
  'disconnected',
  'logged_out',
  'failed',
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * Deterministic state machine transitions for a WhatsApp session.
 */
export const VALID_STATE_TRANSITIONS: Readonly<Record<SessionStatus, readonly SessionStatus[]>> = {
  created: ['connecting', 'disconnected', 'failed'],
  connecting: ['awaiting_qr', 'connected', 'reconnecting', 'disconnected', 'logged_out', 'failed'],
  awaiting_qr: ['connecting', 'connected', 'disconnected', 'logged_out', 'failed'],
  connected: ['reconnecting', 'disconnected', 'logged_out', 'failed'],
  reconnecting: ['connecting', 'awaiting_qr', 'connected', 'disconnected', 'logged_out', 'failed'],
  disconnected: ['connecting', 'failed'],
  logged_out: ['connecting', 'disconnected'],
  failed: ['connecting', 'disconnected'],
};

export interface SessionRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly label?: string;
  readonly status: SessionStatus;
  readonly jid?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SessionPublicInfo {
  readonly id: string;
  readonly ownerId: string;
  readonly label?: string;
  readonly status: SessionStatus;
  readonly jid?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface WebhookEventEnvelope {
  readonly id: string;
  readonly version: '1.0';
  readonly type: ProviderEvent['type'];
  readonly sessionId: string;
  readonly timestamp: number;
  readonly data: ProviderEvent;
}

export type WebhookDeliveryStatus = 'pending' | 'processing' | 'delivered' | 'dead_letter';

export interface WebhookDeliveryRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly payloadJson: string;
  readonly url: string;
  readonly secret: string;
  readonly status: WebhookDeliveryStatus;
  readonly attemptCount: number;
  readonly nextAttemptAt: number;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface WebhookDeliveryStats {
  readonly sessionId: string;
  readonly pending: number;
  readonly delivered: number;
  readonly deadLetter: number;
}

export interface WebhookConfig {
  readonly sessionId: string;
  readonly url: string;
  readonly secret: string;
  readonly events: readonly string[];
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface OutboundTextMessage {
  readonly type: 'text';
  readonly to: string;
  readonly text: string;
  readonly idempotencyKey?: string | undefined;
}

export interface OutboundMediaMessage {
  readonly type: 'image' | 'document' | 'audio' | 'video';
  readonly to: string;
  readonly mediaUrl: string;
  readonly mimeType: string;
  readonly fileName?: string | undefined;
  readonly caption?: string | undefined;
  readonly ptt?: boolean | undefined;
  readonly idempotencyKey?: string | undefined;
}

export type OutboundMessage = OutboundTextMessage | OutboundMediaMessage;

export interface MessageReceipt {
  readonly messageId: string;
  readonly sessionId: string;
  readonly to: string;
  readonly timestamp: number;
}

export interface InboundMessage {
  readonly messageId: string;
  readonly sessionId: string;
  readonly from: string;
  readonly fromAlt?: string;
  readonly participant?: string;
  readonly pushName?: string;
  readonly isGroup: boolean;
  readonly type: string;
  readonly text?: string;
  readonly timestamp: number;
}

export type MessageAckStatus =
  'error' | 'pending' | 'server_ack' | 'delivery_ack' | 'read' | 'played';

export interface MessageAck {
  readonly messageId: string;
  readonly sessionId: string;
  readonly remoteJid: string;
  readonly status: MessageAckStatus;
  readonly timestamp: number;
}

export interface LidPnMapping {
  readonly lid: string;
  readonly pn: string;
}

export interface QrCodeSnapshot {
  readonly sessionId: string;
  readonly qr: string;
  readonly expiresAt: number;
}

export type ProviderEvent =
  | {
      readonly type: 'session.status';
      readonly sessionId: string;
      readonly status: SessionStatus;
      readonly previousStatus: SessionStatus;
      readonly reason?: string;
      readonly timestamp: number;
    }
  | {
      readonly type: 'session.qr';
      readonly sessionId: string;
      readonly qr: string;
      readonly expiresAt: number;
      readonly timestamp: number;
    }
  | {
      readonly type: 'message.received';
      readonly sessionId: string;
      readonly message: InboundMessage;
      readonly timestamp: number;
    }
  | {
      readonly type: 'message.sent';
      readonly sessionId: string;
      readonly receipt: MessageReceipt;
      readonly timestamp: number;
    }
  | {
      readonly type: 'message.ack';
      readonly sessionId: string;
      readonly ack: MessageAck;
      readonly timestamp: number;
    }
  | {
      readonly type: 'lid.mapping';
      readonly sessionId: string;
      readonly mappings: readonly LidPnMapping[];
      readonly timestamp: number;
    }
  | {
      readonly type: 'session.error';
      readonly sessionId: string;
      readonly error: string;
      readonly code?: string;
      readonly timestamp: number;
    };

export interface ResourceSnapshot {
  readonly timestamp: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly heapTotalBytes: number;
  readonly externalBytes: number;
  readonly cpuUserMicros: number;
  readonly cpuSystemMicros: number;
  readonly eventLoopLagMs: number;
  readonly activeSessions: number;
  readonly connectedSessions: number;
}
