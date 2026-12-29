/* eslint-disable no-console */
import { stdin as input, stdout as output } from 'node:process';
import { createInterface } from 'node:readline/promises';
import type { SessionStatus } from '@featherwa/shared';
import { watchSessionQr, type QrPayload } from './qr-watch.js';

const BASE_URL = process.env['FEATHERWA_URL'] ?? 'http://127.0.0.1:3000';
const API_KEY = process.env['FEATHERWA_API_KEY'] ?? 'replace-with-strong-api-key';

async function api(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text.length > 0 ? (JSON.parse(text) as unknown) : {};
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function streamEvents(sessionId: string, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${BASE_URL}/v1/sessions/${sessionId}/events`, {
    headers: { 'x-api-key': API_KEY },
    signal,
  });
  if (!res.ok || res.body === null) {
    return;
  }
  const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data:')) {
          console.log('\n[EVENT]', line.slice(5).trim());
        }
      }
    }
  } catch {
    // Aborted
  }
}

async function main(): Promise<void> {
  const rl = createInterface({ input, output });
  let streamAbort: AbortController | null = null;
  let activeSessionId = '';

  console.log(`FeatherWA Local Test Console (${BASE_URL})`);
  console.log(
    'Commands: create, connect, status, qr, pair, send, events, disconnect, logout, exit',
  );

  try {
    for (;;) {
      const cmd = (await rl.question('\nfeatherwa> ')).trim().toLowerCase();
      if (cmd === 'exit' || cmd === 'quit') break;

      try {
        if (cmd === 'create') {
          const id = (await rl.question('Session ID: ')).trim();
          const res = await api('/v1/sessions', {
            method: 'POST',
            body: JSON.stringify({ id }),
          });
          activeSessionId = id;
          console.log(res);
        } else if (cmd === 'connect') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          activeSessionId = id;
          console.log(await api(`/v1/sessions/${id}/connect`, { method: 'POST' }));
        } else if (cmd === 'status') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          console.log(await api(`/v1/sessions/${id}`));
        } else if (cmd === 'qr') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          activeSessionId = id;
          await watchSessionQr({
            sessionId: id,
            fetchStatus: async (sid) => {
              const res = (await api(`/v1/sessions/${sid}`)) as {
                session: { status: SessionStatus };
              };
              return res.session.status;
            },
            fetchQr: async (sid) => {
              const res = await fetch(`${BASE_URL}/v1/sessions/${sid}/qr`, {
                headers: { 'x-api-key': API_KEY },
              });
              if (res.status === 404) {
                return null;
              }
              if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
              }
              return (await res.json()) as QrPayload;
            },
            writeLine: (line) => console.log(line),
          });
        } else if (cmd === 'pair') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          const phoneNumber = (await rl.question('Phone digits (e.g. 15551234567): ')).trim();
          console.log(
            await api(`/v1/sessions/${id}/pair`, {
              method: 'POST',
              body: JSON.stringify({ phoneNumber }),
            }),
          );
        } else if (cmd === 'send') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          const to = (await rl.question('Recipient JID: ')).trim();
          const text = (await rl.question('Message text: ')).trim();
          console.log(
            await api(`/v1/sessions/${id}/messages`, {
              method: 'POST',
              body: JSON.stringify({ type: 'text', to, text }),
            }),
          );
        } else if (cmd === 'events') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          streamAbort?.abort();
          streamAbort = new AbortController();
          void streamEvents(id, streamAbort.signal);
          console.log(`Subscribed to SSE events for "${id}".`);
        } else if (cmd === 'disconnect') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          console.log(await api(`/v1/sessions/${id}/disconnect`, { method: 'POST' }));
        } else if (cmd === 'logout') {
          const id = activeSessionId || (await rl.question('Session ID: ')).trim();
          console.log(await api(`/v1/sessions/${id}/logout`, { method: 'POST' }));
        } else if (cmd.length > 0) {
          console.log('Unknown command.');
        }
      } catch (err) {
        console.error('Error:', err instanceof Error ? err.message : String(err));
      }
    }
  } finally {
    streamAbort?.abort();
    rl.close();
  }
}

void main();
