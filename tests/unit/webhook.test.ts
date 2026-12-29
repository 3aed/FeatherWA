import { afterEach, describe, expect, it } from 'vitest';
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
