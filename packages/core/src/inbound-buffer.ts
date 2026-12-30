import type { InboundMessage } from '@featherwa/shared';
import type { EventBus } from './event-bus.js';

export interface BufferedInboundMessage {
  readonly messageId: string;
  readonly sessionId: string;
  readonly from: string;
  readonly isGroup: boolean;
  readonly type: string;
  readonly text: string;
  readonly timestamp: number;
  readonly expiresAt: number;
}

export interface InboundMessageBufferOptions {
  readonly maxPerSession?: number;
  readonly maxSessions?: number;
  readonly ttlMs?: number;
}

const DEFAULT_MAX_PER_SESSION = 50;
const DEFAULT_MAX_SESSIONS = 500;
const DEFAULT_TTL_MS = 3_600_000;
const MAX_TEXT_LENGTH = 2_048;

export class InboundMessageBuffer {
  private readonly eventBus: EventBus;
  private readonly maxPerSession: number;
  private readonly maxSessions: number;
  private readonly ttlMs: number;
  private readonly sessions = new Map<string, BufferedInboundMessage[]>();
  private unsubscribe: (() => void) | null = null;

  constructor(eventBus: EventBus, options: InboundMessageBufferOptions = {}) {
    this.eventBus = eventBus;
    this.maxPerSession = options.maxPerSession ?? DEFAULT_MAX_PER_SESSION;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  public start(): void {
    if (this.unsubscribe !== null) {
      return;
    }
    this.unsubscribe = this.eventBus.subscribe('message.received', (event) => {
      if (event.type !== 'message.received') {
        return;
      }
      this.push(event.message);
    });
  }

  public stop(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.sessions.clear();
  }

  public push(msg: InboundMessage): void {
    const now = Date.now();
    let list = this.sessions.get(msg.sessionId);
    if (list === undefined) {
      if (this.sessions.size >= this.maxSessions) {
        const oldestSession = this.sessions.keys().next().value;
        if (oldestSession !== undefined) {
          this.sessions.delete(oldestSession);
        }
      }
      list = [];
      this.sessions.set(msg.sessionId, list);
    }

    const rawText = typeof msg.text === 'string' ? msg.text : '';
    const text =
      rawText.length > MAX_TEXT_LENGTH ? `${rawText.slice(0, MAX_TEXT_LENGTH)}…` : rawText;

    list.push({
      messageId: msg.messageId,
      sessionId: msg.sessionId,
      from: msg.from,
      isGroup: msg.isGroup,
      type: msg.type,
      text,
      timestamp: msg.timestamp,
      expiresAt: now + this.ttlMs,
    });

    while (list.length > this.maxPerSession) {
      list.shift();
    }
  }

  public list(sessionId: string, limit = 20, nowMs = Date.now()): BufferedInboundMessage[] {
    const clamped = Math.min(this.maxPerSession, Math.max(1, Math.floor(limit)));
    const list = this.sessions.get(sessionId);
    if (list === undefined || list.length === 0) {
      return [];
    }

    const active = list.filter((entry) => entry.expiresAt > nowMs);
    if (active.length !== list.length) {
      if (active.length === 0) {
        this.sessions.delete(sessionId);
      } else {
        this.sessions.set(sessionId, active);
      }
    }

    return active.slice(-clamped).reverse();
  }

  public clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
