#!/usr/bin/env node
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline';
import { FeatherWaClient } from '@featherwa/sdk';
import { FeatherWaMcpHandler, type JsonRpcRequest } from './server.js';

const baseUrl = process.env['FEATHERWA_URL'] ?? 'http://127.0.0.1:3000';
const apiKey = process.env['FEATHERWA_API_KEY'] ?? '';

if (apiKey.length === 0) {
  process.stderr.write('FEATHERWA_API_KEY environment variable is required\n');
  process.exit(1);
}

const client = new FeatherWaClient({ baseUrl, apiKey });
const handler = new FeatherWaMcpHandler(client, {
  enableSend: process.env['FEATHERWA_MCP_ENABLE_SEND'] === 'true',
  enableInbound: process.env['FEATHERWA_MCP_ENABLE_INBOUND'] === 'true',
  enableSessionManagement: process.env['FEATHERWA_MCP_ENABLE_SESSION_MANAGEMENT'] === 'true',
});

const rl = createInterface({ input: stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;

  void (async () => {
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const res = await handler.handleRequest(req);
      if (res !== null) {
        stdout.write(`${JSON.stringify(res)}\n`);
      }
    } catch {
      stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        })}\n`,
      );
    }
  })();
});
