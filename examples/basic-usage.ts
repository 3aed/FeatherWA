/* eslint-disable no-console */
/**
 * Example: Interacting with a running FeatherWA server via fetch.
 * Run the server first with `pnpm dev`.
 */
const BASE_URL = 'http://127.0.0.1:3000';
const API_KEY = 'replace-with-strong-api-key';

async function main(): Promise<void> {
  const health = await fetch(`${BASE_URL}/health`);
  console.log('Health:', await health.json());

  const createRes = await fetch(`${BASE_URL}/v1/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
    },
    body: JSON.stringify({ id: 'demo-session', label: 'Demo' }),
  });
  console.log('Create session:', createRes.status, await createRes.json());
}

void main();
