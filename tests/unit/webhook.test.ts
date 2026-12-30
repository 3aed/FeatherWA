import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeHmacSha256,
  createLogger,
  verifyWebhookSignature,
  type WebhookEventEnvelope,
} from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import { EventBus, WebhookDispatcher } from '@featherwa/core';

describe('Durable WebhookDispatcher, replay protection, retries & DLQ', () => {
  let storage: SqliteStorageAdapter;
  let dispatcher: WebhookDispatcher;

  afterEach(async () => {
    await dispatcher?.stop();
    storage?.close();
  });

  it('verifies HMAC-SHA256 webhook signatures and rejects replayed timestamps', () => {
    const secret = 'webhook-secret-at-least-16-chars';
    const body = JSON.stringify({ id: 'e1', version: '1.0', type: 'message.sent' });
    const now = 1_700_000_000_000;
    const validTs = String(now - 10_000);
    const sig = `sha256=${computeHmacSha256(`${validTs}.${body}`, secret)}`;

    expect(verifyWebhookSignature(body, secret, sig, validTs, 300_000, now)).toBe(true);

    // Expired timestamp (> 5 min skew) must fail replay protection
    const staleTs = String(now - 600_000);
    const staleSig = `sha256=${computeHmacSha256(`${staleTs}.${body}`, secret)}`;
    expect(verifyWebhookSignature(body, secret, staleSig, staleTs, 300_000, now)).toBe(false);
  });

  it('persists deliveries, retries failures, moves exhausted items to dead_letter, and recovers pending after restart', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    storage.createSession({ id: 'wh-sess', ownerId: 'owner-1', status: 'created' });
    storage.upsertWebhook({
      sessionId: 'wh-sess',
      url: 'https://93.184.216.34/webhook',
      secret: 'webhook-secret-at-least-16-chars',
      events: ['*'],
      enabled: true,
    });

    const eventBus = new EventBus(logger);
    const deliveredEnvelopes: WebhookEventEnvelope[] = [];
    let shouldFail = true;

    dispatcher = new WebhookDispatcher({
      storage,
      eventBus,
      logger,
      maxRetries: 1,
      httpDeliver: (_url, headers, body) => {
        if (shouldFail) {
          return Promise.resolve({ statusCode: 500 });
        }
        expect(headers['x-featherwa-event-version']).toBe('1.0');
        expect(headers['x-featherwa-event-id']).toBeDefined();
        expect(
          verifyWebhookSignature(
            body,
            'webhook-secret-at-least-16-chars',
            headers['x-featherwa-signature-256'] ?? '',
            headers['x-featherwa-timestamp'] ?? '',
          ),
        ).toBe(true);
        deliveredEnvelopes.push(JSON.parse(body) as WebhookEventEnvelope);
        return Promise.resolve({ statusCode: 200 });
      },
    });

    // Emit event while endpoint returns 500 -> exhausts 1 retry -> dead_letter
    eventBus.emit({
      type: 'session.status',
      sessionId: 'wh-sess',
      status: 'connected',
      previousStatus: 'connecting',
      timestamp: Date.now(),
    });

    await new Promise((r) => setTimeout(r, 700));
    const statsAfterFail = storage.getWebhookStats('wh-sess');
    expect(statsAfterFail.deadLetter).toBe(1);
    expect(storage.listWebhookDeadLetters('wh-sess')).toHaveLength(1);

    // Simulate process restart recovery for a due pending delivery
    shouldFail = false;
    storage.enqueueWebhookDelivery({
      id: 'due-1',
      sessionId: 'wh-sess',
      eventId: 'evt-due-1',
      eventType: 'message.sent',
      payloadJson: JSON.stringify({
        id: 'evt-due-1',
        version: '1.0',
        type: 'message.sent',
        sessionId: 'wh-sess',
        timestamp: Date.now(),
        data: {
          type: 'message.sent',
          sessionId: 'wh-sess',
          receipt: { messageId: 'm1', sessionId: 'wh-sess', to: '1@s.whatsapp.net', timestamp: 1 },
          timestamp: 1,
        },
      }),
      url: 'https://93.184.216.34/webhook',
      secret: 'webhook-secret-at-least-16-chars',
      nextAttemptAt: Date.now() - 100,
    });

    const recovered = dispatcher.recoverPending();
    expect(recovered).toBe(1);
    await new Promise((r) => setTimeout(r, 50));

    expect(deliveredEnvelopes).toHaveLength(1);
    expect(storage.getWebhookStats('wh-sess').delivered).toBe(1);
  });

  it('isolates a stalled session, caps global concurrency, and serializes each session', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    const eventBus = new EventBus(logger);
    const sessions = ['slow', 'fast-1', 'fast-2', 'fast-3'];
    for (const id of sessions) {
      storage.createSession({ id, ownerId: id, status: 'connected' });
      storage.upsertWebhook({
        sessionId: id,
        url: `https://example.com/${id}`,
        secret: 'webhook-secret-at-least-16-chars',
        events: ['*'],
        enabled: true,
      });
    }

    const started: string[] = [];
    const running = new Set<string>();
    let peak = 0;
    let releaseSlow: (() => void) | undefined;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    dispatcher = new WebhookDispatcher({
      storage,
      eventBus,
      logger,
      maxConcurrency: 2,
      httpDeliver: async (_url, _headers, body) => {
        const { sessionId } = JSON.parse(body) as WebhookEventEnvelope;
        expect(running.has(sessionId)).toBe(false);
        running.add(sessionId);
        peak = Math.max(peak, running.size);
        started.push(sessionId);
        try {
          if (sessionId === 'slow') await slowGate;
          else await new Promise((resolve) => setTimeout(resolve, 10));
          return { statusCode: 200 };
        } finally {
          running.delete(sessionId);
        }
      },
    });

    const emit = (sessionId: string) =>
      eventBus.emit({
        type: 'session.status',
        sessionId,
        status: 'connected',
        previousStatus: 'connecting',
        timestamp: Date.now(),
      });
    // Many events from one blocked session must not reserve every worker.
    for (let i = 0; i < 8; i++) emit('slow');
    for (const id of sessions.slice(1)) emit(id);

    try {
      await vi.waitFor(() => {
        for (const id of sessions.slice(1)) expect(storage.getWebhookStats(id).delivered).toBe(1);
      });
      expect(started.filter((id) => id === 'slow')).toHaveLength(1);
      expect(storage.getWebhookStats('slow').pending).toBe(8);
      expect(dispatcher.pendingCount).toBe(8);
      expect(peak).toBe(2);
    } finally {
      releaseSlow?.();
    }

    await vi.waitFor(() => expect(storage.getWebhookStats('slow').delivered).toBe(8));
    expect(dispatcher.pendingCount).toBe(0);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('claims one due event per available session and recovers expired leases', () => {
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    const now = Date.now();
    for (const id of ['lease-a', 'lease-b', 'lease-c']) {
      storage.createSession({ id, ownerId: id, status: 'connected' });
      for (let i = 0; i < 2; i++) {
        storage.enqueueWebhookDelivery({
          id: `${id}-${i}`,
          sessionId: id,
          eventId: `event-${id}-${i}`,
          eventType: 'session.status',
          payloadJson: '{}',
          url: 'https://example.com/webhook',
          secret: 'webhook-secret-at-least-16-chars',
          nextAttemptAt: now - 1,
        });
      }
    }

    const first = storage.claimDueWebhookDeliveries(now, 2, 100);
    expect(first.map((item) => item.sessionId)).toEqual(['lease-a', 'lease-b']);
    const second = storage.claimDueWebhookDeliveries(now + 1, 10, 100);
    expect(second.map((item) => item.sessionId)).toEqual(['lease-c']);
    expect(storage.claimDueWebhookDeliveries(now + 2, 10, 100)).toHaveLength(0);
    expect(storage.getWebhookPendingCount()).toBe(6);

    const recovered = storage.claimDueWebhookDeliveries(now + 101, 10, 100, ['lease-a']);
    expect(recovered.map((item) => item.sessionId)).toEqual(['lease-b', 'lease-c']);
    expect(recovered.map((item) => item.id)).toEqual(['lease-b-0', 'lease-c-0']);
  });

  it('leaves timed-out shutdown work leased for recovery and ignores late HTTP completion', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    storage.createSession({ id: 'shutdown-webhook', ownerId: 'owner-1', status: 'connected' });
    storage.upsertWebhook({
      sessionId: 'shutdown-webhook',
      url: 'https://example.com/webhook',
      secret: 'webhook-secret-at-least-16-chars',
      events: ['*'],
      enabled: true,
    });
    const eventBus = new EventBus(logger);
    let finish: (() => void) | undefined;
    let started = false;
    dispatcher = new WebhookDispatcher({
      storage,
      eventBus,
      logger,
      httpDeliver: async () => {
        started = true;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { statusCode: 200 };
      },
    });
    eventBus.emit({
      type: 'session.status',
      sessionId: 'shutdown-webhook',
      status: 'connected',
      previousStatus: 'connecting',
      timestamp: Date.now(),
    });
    await vi.waitFor(() => expect(started).toBe(true));
    await dispatcher.stop(1);
    finish?.();
    // Flush the asynchronous delivery continuation.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(storage.getWebhookStats('shutdown-webhook').pending).toBe(1);
    expect(storage.getWebhookStats('shutdown-webhook').delivered).toBe(0);
    const recovered = storage.claimDueWebhookDeliveries(Date.now() + 60_001, 1);
    expect(recovered).toHaveLength(1);
  });

  it('honors webhook disablement and secret rotation on pending deliveries', async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    storage.createSession({ id: 'rot-sess', ownerId: 'owner-1', status: 'created' });
    storage.upsertWebhook({
      sessionId: 'rot-sess',
      url: 'https://93.184.216.34/webhook',
      secret: 'old-secret-at-least-16-chars',
      events: ['*'],
      enabled: true,
    });

    const eventBus = new EventBus(logger);
    let observedSig = '';
    let observedBody = '';
    let observedTs = '';

    dispatcher = new WebhookDispatcher({
      storage,
      eventBus,
      logger,
      maxRetries: 0,
      httpDeliver: (_url, headers, body) => {
        observedSig = headers['x-featherwa-signature-256'] ?? '';
        observedTs = headers['x-featherwa-timestamp'] ?? '';
        observedBody = body;
        return Promise.resolve({ statusCode: 200 });
      },
    });

    // Rotate secret before pending delivery is claimed
    storage.enqueueWebhookDelivery({
      id: 'rot-1',
      sessionId: 'rot-sess',
      eventId: 'evt-rot-1',
      eventType: 'message.sent',
      payloadJson: JSON.stringify({ id: 'evt-rot-1', version: '1.0', type: 'message.sent' }),
      url: 'https://93.184.216.34/webhook',
      secret: 'old-secret-at-least-16-chars',
      nextAttemptAt: Date.now() - 10,
    });
    storage.upsertWebhook({
      sessionId: 'rot-sess',
      url: 'https://93.184.216.34/webhook',
      secret: 'new-rotated-secret-16-chars',
      events: ['*'],
      enabled: true,
    });

    dispatcher.recoverPending();
    await new Promise((r) => setTimeout(r, 50));

    expect(
      verifyWebhookSignature(observedBody, 'new-rotated-secret-16-chars', observedSig, observedTs),
    ).toBe(true);

    // Disable webhook -> pending delivery moves to dead_letter without HTTP call
    storage.upsertWebhook({
      sessionId: 'rot-sess',
      url: 'https://93.184.216.34/webhook',
      secret: 'new-rotated-secret-16-chars',
      events: ['*'],
      enabled: false,
    });
    storage.enqueueWebhookDelivery({
      id: 'dis-1',
      sessionId: 'rot-sess',
      eventId: 'evt-dis-1',
      eventType: 'message.sent',
      payloadJson: JSON.stringify({ id: 'evt-dis-1', version: '1.0', type: 'message.sent' }),
      url: 'https://93.184.216.34/webhook',
      secret: 'new-rotated-secret-16-chars',
      nextAttemptAt: Date.now() - 10,
    });
    dispatcher.recoverPending();
    await new Promise((r) => setTimeout(r, 50));
    expect(storage.getWebhookStats('rot-sess').deadLetter).toBe(1);
  });
});
