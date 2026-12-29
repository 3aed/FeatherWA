import {
  BoundedQueue,
  computeHmacSha256,
  safeHttpRequest,
  type Logger,
  type ProviderEvent,
} from '@featherwa/shared';
import type { StorageAdapter } from '@featherwa/storage';
import type { EventBus } from './event-bus.js';

export interface WebhookDispatcherOptions {
  readonly storage: StorageAdapter;
  readonly eventBus: EventBus;
  readonly logger: Logger;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly maxQueueSize?: number;
  readonly maxRetryTimers?: number;
}

interface QueuedDelivery {
  readonly event: ProviderEvent;
  readonly url: string;
  readonly secret: string;
  readonly attempt: number;
}

/**
 * Bounded, asynchronous webhook dispatcher with HMAC-SHA256 signatures,
 * SSRF-safe pinned-DNS HTTP delivery, and exponential retry backoff.
 */
export class WebhookDispatcher {
  private readonly storage: StorageAdapter;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxRetryTimers: number;
  private readonly queue: BoundedQueue<QueuedDelivery>;
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private readonly unsubscribe: () => void;
  private processing = false;
  private stopped = false;

  constructor(options: WebhookDispatcherOptions) {
    this.storage = options.storage;
    this.logger = options.logger.child({ component: 'WebhookDispatcher' });
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.maxRetryTimers = options.maxRetryTimers ?? 1_000;
    this.queue = new BoundedQueue<QueuedDelivery>(options.maxQueueSize ?? 1_000, 'drop-oldest');

    this.unsubscribe = options.eventBus.subscribe('*', (event) => {
      this.enqueue(event);
    });
  }

  public get pendingCount(): number {
    return this.queue.size;
  }

  public getStats(): {
    pendingCount: number;
    droppedCount: number;
    activeRetryTimers: number;
  } {
    return {
      pendingCount: this.queue.size,
      droppedCount: this.queue.droppedCount,
      activeRetryTimers: this.retryTimers.size,
    };
  }

  public stop(): void {
    this.stopped = true;
    this.unsubscribe();
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.queue.clear();
  }

  private enqueue(event: ProviderEvent): void {
    if (this.stopped) return;
    const webhook = this.storage.getWebhook(event.sessionId);
    if (webhook === undefined || !webhook.enabled) {
      return;
    }
    if (!webhook.events.includes('*') && !webhook.events.includes(event.type)) {
      return;
    }

    const prevDropped = this.queue.droppedCount;
    this.queue.push({
      event,
      url: webhook.url,
      secret: webhook.secret,
      attempt: 0,
    });
    if (this.queue.droppedCount > prevDropped) {
      this.logger.warn(
        { droppedCount: this.queue.droppedCount, sessionId: event.sessionId },
        'Webhook queue full; dropped oldest event',
      );
    }
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.processing || this.stopped) {
      return;
    }
    this.processing = true;
    try {
      while (!this.stopped && this.queue.size > 0) {
        const item = this.queue.shift();
        if (item === undefined) break;
        await this.deliver(item);
      }
    } finally {
      this.processing = false;
    }
  }

  private async deliver(item: QueuedDelivery): Promise<void> {
    const timestamp = String(Date.now());
    const body = JSON.stringify(item.event);
    const signature = computeHmacSha256(`${timestamp}.${body}`, item.secret);

    try {
      const response = await safeHttpRequest(item.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-featherwa-signature-256': `sha256=${signature}`,
          'x-featherwa-timestamp': timestamp,
          'x-featherwa-event': item.event.type,
        },
        body,
        timeoutMs: this.timeoutMs,
        maxResponseBytes: 4096,
      });

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`Webhook HTTP ${response.statusCode}`);
      }
    } catch (err) {
      if (
        item.attempt < this.maxRetries &&
        !this.stopped &&
        this.retryTimers.size < this.maxRetryTimers
      ) {
        const delayMs = Math.min(15_000, 500 * Math.pow(2, item.attempt));
        const retryTimer = setTimeout(() => {
          this.retryTimers.delete(retryTimer);
          if (!this.stopped) {
            this.queue.push({ ...item, attempt: item.attempt + 1 });
            void this.drain();
          }
        }, delayMs);
        retryTimer.unref();
        this.retryTimers.add(retryTimer);
      } else {
        this.logger.warn(
          { err, sessionId: item.event.sessionId, eventType: item.event.type },
          'Webhook delivery failed after retries',
        );
      }
    }
  }
}
