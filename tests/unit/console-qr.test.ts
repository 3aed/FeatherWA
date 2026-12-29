import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '@featherwa/shared';
import { renderQrAscii, watchSessionQr, type QrPayload } from '../../apps/server/src/qr-watch.js';

describe('Local test console QR rendering & watch', () => {
  it('renders a scannable ASCII QR locally without network calls', async () => {
    const ascii = await renderQrAscii('https://wa.me/settings/linked_devices#2@test');
    expect(ascii.length).toBeGreaterThan(20);
    expect(ascii).toContain('\n');
  });

  it('auto-refreshes expired QR, displays remaining TTL, and stops when connected', async () => {
    const statuses: SessionStatus[] = ['awaiting_qr', 'awaiting_qr', 'connected'];
    const qrs: Array<QrPayload | null> = [
      { qr: 'qr-v1', expiresAt: Date.now() + 20_000 },
      { qr: 'qr-v2', expiresAt: Date.now() + 30_000 },
      null,
    ];
    let idx = 0;
    const lines: string[] = [];

    const result = await watchSessionQr({
      sessionId: 's-qr',
      fetchStatus: () => {
        const s = statuses[Math.min(idx, statuses.length - 1)] ?? 'connected';
        return Promise.resolve(s);
      },
      fetchQr: () => {
        const q = qrs[idx] ?? null;
        idx += 1;
        return Promise.resolve(q);
      },
      renderQr: (qr) => Promise.resolve(`[ASCII:${qr}]`),
      writeLine: (line) => lines.push(line),
      pollIntervalMs: 5,
      maxWaitMs: 5_000,
    });

    expect(result).toBe('connected');
    const output = lines.join('\n');
    expect(output).toContain('[ASCII:qr-v1]');
    expect(output).toContain('[QR Refreshed]');
    expect(output).toContain('[ASCII:qr-v2]');
    expect(output).toContain('expires in');
    expect(output).toContain('is connected! Stopping QR display.');
  });

  it('stops cleanly after maxNullPolls when no QR becomes available', async () => {
    const lines: string[] = [];
    const result = await watchSessionQr({
      sessionId: 's-timeout',
      fetchStatus: () => Promise.resolve('awaiting_qr'),
      fetchQr: () => Promise.resolve(null),
      writeLine: (line) => lines.push(line),
      pollIntervalMs: 5,
      maxWaitMs: 5_000,
      maxNullPolls: 3,
    });

    expect(result).toBe('timeout');
    expect(lines.join('\n')).toContain('No QR became available after 3 attempts');
  });
});
