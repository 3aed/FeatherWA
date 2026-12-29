/* eslint-disable no-console */
import { FeatherWaClient } from '@featherwa/sdk';

async function main(): Promise<void> {
  const client = new FeatherWaClient({
    baseUrl: process.env['FEATHERWA_URL'] ?? 'http://127.0.0.1:3000',
    apiKey: process.env['FEATHERWA_API_KEY'] ?? 'replace-with-strong-api-key',
  });

  const health = await client.health();
  console.log('Server health:', health.status);

  const sessions = await client.listSessions();
  console.log('Authorized sessions:', sessions.length);
}

void main();
