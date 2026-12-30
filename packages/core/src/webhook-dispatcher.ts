import { randomUUID } from 'node:crypto';
import {
  computeHmacSha256,
  safeHttpRequest,
  type Logger,
  type ProviderEvent,
  type WebhookDeliveryRecord,
  type WebhookEventEnvelope,
} from '@featherwa/shared';
import type { StorageAdapter } from '@featherwa/storage';
import type { EventBus } from './event-bus.js';

export type WebhookHttpDeliverFn = (
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
) => Promise<{ statusCode: number }>;

export interface WebhookDispatcherOptions {
  readonly storage: StorageAdapter;
  readonly eventBus: EventBus;
  readonly logger: Logger;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  /** @deprecated Durable SQLite backlog replaces the in-memory queue. Retained as a cap on in-flight work. */
  readonly maxQueueSize?: number;
  readonly maxConcurrency?: number;
  readonly maxPendingPerSession?: number;
  readonly maxRetryTimers?: number;
  readonly recoveryIntervalMs?: number;
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly httpDeliver?: WebhookHttpDeliverFn;
}

function createDefaultHttpDeliver(allowedOrigins?: ReadonlySet<string>): WebhookHttpDeliverFn {
  return async (url, headers, body, timeoutMs) => {
    return safeHttpRequest(url, {
      method: 'POST',
      headers,
      body,
      timeoutMs,
      maxResponseBytes: 4096,
      ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
    });
  };
}

/**
 * Durable, SQLite-backed webhook dispatcher with at-least-once delivery semantics,
 * atomic delivery claims, periodic recovery of due/stranded/future-dated retries,
 * versioned event envelopes, HMAC-SHA256 signatures, and dead-letter handling.
 */
export class WebhookDispatcher {
  private readonly storage: StorageAdapter;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxPendingPerSession: number;
  private readonly maxRetryTimers: number;
  private readonly recoveryIntervalMs: number;
  private readonly httpDeliver: WebhookHttpDeliverFn;
  private readonly maxConcurrency: number;
  private readonly inFlight = new Map<string, Promise<void>>();
  private droppedCount = 0;
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private recoveryTimer: NodeJS.Timeout | null = null;
  private readonly unsubscribe: () => void;
  private abandonInFlight = false;
  private stopped = false;

  constructor(options: WebhookDispatcherOptions) {
    this.storage = options.storage;
    this.logger = options.logger.child({ component: 'WebhookDispatcher' });
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.maxPendingPerSession = options.maxPendingPerSession ?? 1_000;
    this.maxRetryTimers = options.maxRetryTimers ?? 1_000;
    this.recoveryIntervalMs = options.recoveryIntervalMs ?? 5_000;
    this.httpDeliver = options.httpDeliver ?? createDefaultHttpDeliver(options.allowedOrigins);
    const concurrency = Math.min(options.maxConcurrency ?? 4, options.maxQueueSize ?? 1_000);
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw new RangeError('Webhook maxConcurrency must be between 1 and 64');
    }
    this.maxConcurrency = concurrency;

    this.unsubscribe = options.eventBus.subscribe('*', (event) => {
      this.enqueue(event);
    });
  }

  public get pendingCount(): number {
    return this.storage.getWebhookPendingCount();
  }

  public getStats(): {
    pendingCount: number;
    droppedCount: number;
    activeRetryTimers: number;
  } {
    return {
      pendingCount: this.pendingCount,
      droppedCount: this.droppedCount,
      activeRetryTimers: this.retryTimers.size,
    };
  }

  /**
   * Starts bounded periodic recovery for due deliveries, future-dated retries
   * after restart, and durable events waiting for a free delivery slot.
   */
  public startPeriodicRecovery(): void {
    if (this.recoveryTimer !== null || this.stopped) {
      return;
    }
    this.recoveryTimer = setInterval(() => {
      if (!this.stopped) {
        try {
          this.recoverPending(50);
        } catch (err) {
          this.logger.error({ err }, 'Periodic webhook recovery failed');
        }
      }
    }, this.recoveryIntervalMs);
    this.recoveryTimer.unref();
  }

  /**
   * Atomically claims due pending deliveries from SQLite and schedules them.
   */
  public recoverPending(limit = 100): number {
    if (this.stopped) return 0;
    const available = Math.min(limit, this.maxConcurrency - this.inFlight.size);
    if (available <= 0) return 0;
    // Claim only work that can begin immediately: one due delivery per session.
    // SQLite is the durable queue; do not lease an in-memory backlog.
    const due = this.storage.claimDueWebhookDeliveries(Date.now(), available, 60_000, [
      ...this.inFlight.keys(),
    ]);
    for (const record of due) {
      const task = Promise.resolve()
        .then(() => this.deliver(record))
        .catch((err: unknown) => {
          this.logger.error({ err, eventId: record.eventId }, 'Webhook delivery worker failed');
        })
        .finally(() => {
          this.inFlight.delete(record.sessionId);
          if (!this.stopped) {
            try {
              this.recoverPending();
            } catch (err) {
              this.logger.error({ err }, 'Webhook recovery failed; will retry periodically');
            }
          }
        });
      this.inFlight.set(record.sessionId, task);
    }
    return due.length;
  }

  public async stop(drainTimeoutMs = 3_000): Promise<void> {
    this.stopped = true;
    this.unsubscribe();
    if (this.recoveryTimer !== null) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();

    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...this.inFlight.values()]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, drainTimeoutMs);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        // If the deadline expired the outstanding leases remain recoverable on restart.
        // Late HTTP completions must not access storage after the caller closes it.
        this.abandonInFlight = true;
      }
    }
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

    const stats = this.storage.getWebhookStats(event.sessionId);
    if (stats.pending >= this.maxPendingPerSession) {
      this.droppedCount += 1;
      this.logger.warn(
        { sessionId: event.sessionId, pending: stats.pending },
        'Per-session durable webhook queue full; dropping event',
      );
      return;
    }

    const eventId = randomUUID();
    const envelope: WebhookEventEnvelope = {
      id: eventId,
      version: '1.0',
      type: event.type,
      sessionId: event.sessionId,
      timestamp: event.timestamp,
      data: event,
    };

    this.storage.enqueueWebhookDelivery({
      id: randomUUID(),
      sessionId: event.sessionId,
      eventId,
      eventType: event.type,
      payloadJson: JSON.stringify(envelope),
      url: webhook.url,
      secret: webhook.secret,
      nextAttemptAt: Date.now(),
    });

    this.recoverPending();
  }

  private async deliver(item: WebhookDeliveryRecord): Promise<void> {
    if (this.abandonInFlight) return;
    // Re-check current webhook config to honor disablement and secret rotation
    const currentWebhook = this.storage.getWebhook(item.sessionId);
    if (currentWebhook === undefined || !currentWebhook.enabled) {
      this.storage.markWebhookDeadLetter(
        item.id,
        item.attemptCount,
        'Webhook disabled or deleted prior to delivery',
      );
      return;
    }

    const activeSecret = currentWebhook.secret;
    const activeUrl = currentWebhook.url;
    const timestamp = String(Date.now());
    const signature = computeHmacSha256(`${timestamp}.${item.payloadJson}`, activeSecret);

    try {
      const response = await this.httpDeliver(
        activeUrl,
        {
          'content-type': 'application/json',
          'x-featherwa-event-id': item.eventId,
          'x-featherwa-event-version': '1.0',
          'x-featherwa-event': item.eventType,
          'x-featherwa-timestamp': timestamp,
          'x-featherwa-signature-256': `sha256=${signature}`,
        },
        item.payloadJson,
        this.timeoutMs,
      );

      if (this.abandonInFlight) return;
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`Webhook HTTP ${response.statusCode}`);
      }
      this.storage.markWebhookDelivered(item.id);
    } catch (err) {
      if (this.abandonInFlight) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      const nextAttemptCount = item.attemptCount + 1;

      if (nextAttemptCount <= this.maxRetries) {
        const delayMs = Math.min(15_000, 500 * Math.pow(2, item.attemptCount));
        const nextAttemptAt = Date.now() + delayMs;
        this.storage.scheduleWebhookRetry(item.id, nextAttemptCount, nextAttemptAt, errMsg);

        // Even at timer capacity or during shutdown, persist the retry for periodic
        // recovery rather than prematurely dead-lettering it.
        if (!this.stopped && this.retryTimers.size < this.maxRetryTimers) {
          const retryTimer = setTimeout(() => {
            this.retryTimers.delete(retryTimer);
            if (!this.stopped) {
              try {
                this.recoverPending();
              } catch (err) {
                this.logger.error({ err }, 'Webhook retry recovery failed');
              }
            }
          }, delayMs);
          retryTimer.unref();
          this.retryTimers.add(retryTimer);
        }
      } else {
        this.storage.markWebhookDeadLetter(item.id, nextAttemptCount, errMsg);
        this.logger.warn(
          { err, sessionId: item.sessionId, eventType: item.eventType, eventId: item.eventId },
          'Webhook moved to dead_letter after retries',
        );
      }
    }
  }
}
