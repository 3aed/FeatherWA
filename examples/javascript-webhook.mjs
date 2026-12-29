/* eslint-disable no-console */
/* global process, Buffer, fetch, console */
import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE_URL = process.env['FEATHERWA_URL'] ?? 'http://127.0.0.1:3000';
const API_KEY = process.env['FEATHERWA_API_KEY'] ?? 'replace-with-strong-api-key';

/**
 * Verifies a FeatherWA webhook signature with a 5-minute replay-protection window.
 */
export function verifyFeatherWaWebhook(
  rawBody,
  secret,
  signatureHeader,
  timestampHeader,
  maxSkewMs = 300_000,
) {
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > maxSkewMs) {
    return false;
  }
  const provided = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length)
    : signatureHeader;
  const expected = createHmac('sha256', secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function main() {
  const res = await fetch(`${BASE_URL}/v1/sessions`, {
    headers: { 'x-api-key': API_KEY },
  });
  console.log('Sessions:', res.status, await res.json());

  const sampleBody = JSON.stringify({ id: 'evt-1', version: '1.0', type: 'message.sent' });
  const ts = String(Date.now());
  const secret = 'my-webhook-secret-16chars';
  const sig = `sha256=${createHmac('sha256', secret).update(`${ts}.${sampleBody}`).digest('hex')}`;
  console.log('Webhook signature valid:', verifyFeatherWaWebhook(sampleBody, secret, sig, ts));
}

void main();
