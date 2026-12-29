import qrcode from 'qrcode-terminal';
import type { SessionStatus } from '@featherwa/shared';

export interface QrPayload {
  readonly qr: string;
  readonly expiresAt: number;
}

export interface WatchQrOptions {
  readonly sessionId: string;
  readonly fetchStatus: (sessionId: string) => Promise<SessionStatus>;
  readonly fetchQr: (sessionId: string) => Promise<QrPayload | null>;
  readonly renderQr?: (qr: string) => Promise<string>;
  readonly writeLine: (line: string) => void;
  readonly pollIntervalMs?: number;
  readonly maxWaitMs?: number;
  readonly maxNullPolls?: number;
  readonly signal?: AbortSignal;
}

export function renderQrAscii(qr: string): Promise<string> {
  return new Promise((resolve) => {
    qrcode.generate(qr, { small: true }, (ascii) => {
      resolve(ascii);
    });
  });
}

/**
 * Polls session status and QR endpoint, rendering scannable ASCII QR codes locally,
 * auto-refreshing when a new QR is issued, displaying remaining TTL, and stopping
 * immediately once the session connects or reaches a terminal state.
 */
export async function watchSessionQr(options: WatchQrOptions): Promise<SessionStatus | 'timeout'> {
  const renderQr = options.renderQr ?? renderQrAscii;
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const maxWaitMs = options.maxWaitMs ?? 90_000;
  const maxNullPolls = options.maxNullPolls ?? 15;
  const deadline = Date.now() + maxWaitMs;

  let lastQr: string | null = null;
  let lastExpiresAt = 0;
  let consecutiveNullPolls = 0;

  while (Date.now() < deadline) {
    if (options.signal?.aborted === true) {
      return 'timeout';
    }

    const status = await options.fetchStatus(options.sessionId);
    if (status === 'connected') {
      options.writeLine(`Session "${options.sessionId}" is connected! Stopping QR display.`);
      return 'connected';
    }
    if (status === 'disconnected' || status === 'logged_out' || status === 'failed') {
      options.writeLine(`Session "${options.sessionId}" is ${status}. Stopping QR display.`);
      return status;
    }

    const qrData = await options.fetchQr(options.sessionId);
    if (qrData !== null) {
      consecutiveNullPolls = 0;
      const remainingSec = Math.max(0, Math.ceil((qrData.expiresAt - Date.now()) / 1000));
      if (qrData.qr !== lastQr) {
        const isRefresh = lastQr !== null;
        lastQr = qrData.qr;
        lastExpiresAt = qrData.expiresAt;
        const ascii = await renderQr(qrData.qr);
        options.writeLine(
          isRefresh
            ? `\n[QR Refreshed] Scan with WhatsApp (expires in ${remainingSec}s):`
            : `\nScan this QR with WhatsApp -> Linked Devices (expires in ${remainingSec}s):`,
        );
        options.writeLine(ascii);
      } else if (Date.now() >= lastExpiresAt) {
        options.writeLine('Current QR expired; waiting for refreshed QR...');
      } else {
        options.writeLine(`QR remaining: ${remainingSec}s`);
      }
    } else {
      consecutiveNullPolls += 1;
      if (lastQr !== null) {
        options.writeLine('QR expired; waiting for next QR...');
        lastQr = null;
      } else {
        options.writeLine(
          `Waiting for QR (current status: ${status}, attempt ${consecutiveNullPolls}/${maxNullPolls})...`,
        );
      }
      if (consecutiveNullPolls >= maxNullPolls) {
        options.writeLine(
          `No QR became available after ${maxNullPolls} attempts. Stopping QR watch.`,
        );
        return 'timeout';
      }
    }

    await sleep(pollIntervalMs, options.signal);
  }

  options.writeLine('QR watch timed out.');
  return 'timeout';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
