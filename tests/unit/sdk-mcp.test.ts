import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createLogger } from '@featherwa/shared';
import { SqliteStorageAdapter } from '@featherwa/storage';
import {
  ConnectionLifecycleManager,
  EventBus,
  MessageService,
  ResourceMonitor,
  SessionManager,
  type WhatsAppProvider,
} from '@featherwa/core';
import { createApp } from '@featherwa/api';
import { FeatherWaApiError, FeatherWaClient } from '@featherwa/sdk';
import { FeatherWaMcpHandler } from '@featherwa/mcp';
import { createDashboardServer } from '../../apps/dashboard/src/index.js';

const mockProvider: WhatsAppProvider = {
  onEvent: () => () => {},
  isConnected: () => true,
  connect: () => Promise.resolve(),
  disconnect: () => Promise.resolve(),
  logout: () => Promise.resolve(),
  sendMessage: (sessionId, msg) =>
    Promise.resolve({ messageId: 'sdk-msg-1', sessionId, to: msg.to, timestamp: Date.now() }),
  dispose: () => Promise.resolve(),
};

describe('TypeScript SDK, MCP Server & Optional Dashboard', () => {
  let storage: SqliteStorageAdapter;
  let sessionManager: SessionManager;
  let monitor: ResourceMonitor;
  let httpServer: Server;
  let baseUrl: string;

  beforeEach(async () => {
    const logger = createLogger({ level: 'silent' });
    storage = new SqliteStorageAdapter(':memory:');
    storage.init();
    const eventBus = new EventBus(logger);
    const lifecycle = new ConnectionLifecycleManager(logger);
    sessionManager = new SessionManager({
      storage,
      provider: mockProvider,
      lifecycle,
      eventBus,
      logger,
      maxSessions: 10,
    });
    const messageService = new MessageService({
      sessionManager,
      provider: mockProvider,
      eventBus,
      logger,
    });
    monitor = new ResourceMonitor(sessionManager);
    monitor.start();

    const app = createApp({
      storage,
      sessionManager,
      messageService,
      resourceMonitor: monitor,
      eventBus,
      logger,
      apiKeys: new Map([['sdk-key', 'sdk-owner']]),
    });

    httpServer = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const url = `http://127.0.0.1${req.url ?? '/'}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers.set(k, v);
        }
        const webReq = new Request(url, {
          method: req.method ?? 'GET',
          headers,
          ...(body !== undefined && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
        });
        const webRes = await app.fetch(webReq);
        res.statusCode = webRes.status;
        webRes.headers.forEach((val, key) => res.setHeader(key, val));
        res.end(Buffer.from(await webRes.arrayBuffer()));
      })();
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await sessionManager.shutdown();
    monitor.stop();
    storage.close();
  });

  it('supports TypeScript SDK lifecycle, messaging, and typed errors', async () => {
    const client = new FeatherWaClient({ baseUrl, apiKey: 'sdk-key' });
    const created = await client.createSession('sdk-s1', 'SDK Test');
    expect(created.id).toBe('sdk-s1');

    storage.updateSessionStatus('sdk-s1', 'connected');
    const receipt = await client.sendMessage('sdk-s1', {
      type: 'text',
      to: '15551234567',
      text: 'Hello SDK',
      idempotencyKey: 'sdk-idem-1',
    });
    expect(receipt.messageId).toBe('sdk-msg-1');

    const badClient = new FeatherWaClient({ baseUrl, apiKey: 'wrong-key', maxRetries: 0 });
    await expect(badClient.listSessions()).rejects.toThrow(FeatherWaApiError);
  });

  it('enforces MCP explicit confirmation and consent before sending messages', async () => {
    const client = new FeatherWaClient({ baseUrl, apiKey: 'sdk-key' });
    await client.createSession('mcp-s1');
    storage.updateSessionStatus('mcp-s1', 'connected');

    const mcp = new FeatherWaMcpHandler(client);
    const initRes = await mcp.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect((initRes?.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
      'featherwa-mcp',
    );

    const listRes = await mcp.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_sessions', arguments: {} },
    });
    expect((listRes?.result as { isError: boolean }).isError).toBe(false);

    // Must reject send_message without confirm=true and consentConfirmed=true
    const unconfirmed = await mcp.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'send_message',
        arguments: {
          sessionId: 'mcp-s1',
          to: '15551234567',
          text: 'Blocked',
          confirm: false,
          consentConfirmed: true,
        },
      },
    });
    expect((unconfirmed?.result as { isError: boolean }).isError).toBe(true);

    const confirmed = await mcp.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'send_message',
        arguments: {
          sessionId: 'mcp-s1',
          to: '15551234567',
          text: 'Approved',
          confirm: true,
          consentConfirmed: true,
        },
      },
    });
    expect((confirmed?.result as { isError: boolean }).isError).toBe(false);
  });

  it('serves optional Dashboard static assets with strict CSP', async () => {
    const dash = createDashboardServer();
    await new Promise<void>((resolve) => dash.listen(0, '127.0.0.1', () => resolve()));
    const addr = dash.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    const html = await res.text();
    expect(html).toContain('FeatherWA Developer Dashboard');
    await new Promise<void>((resolve) => dash.close(() => resolve()));
  });
});
