import { z } from 'zod';
import type { FeatherWaClient } from '@featherwa/sdk';

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

const getStatusArgs = z.object({
  sessionId: z.string().min(1),
});

const sendMessageArgs = z.object({
  sessionId: z.string().min(1),
  to: z.string().min(5),
  text: z.string().min(1).max(4096),
  confirm: z.boolean(),
  consentConfirmed: z.boolean(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const MCP_TOOLS = [
  {
    name: 'list_sessions',
    description: 'List WhatsApp sessions owned by the configured FeatherWA API key.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_session_status',
    description: 'Get the current lifecycle status of an authorized WhatsApp session.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: { sessionId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_webhook_stats',
    description: 'Get webhook delivery statistics (pending, delivered, deadLetter) for a session.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: { sessionId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description:
      'Send a text message from an authorized connected session. Requires explicit confirm=true and consentConfirmed=true.',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'to', 'text', 'confirm', 'consentConfirmed'],
      properties: {
        sessionId: { type: 'string' },
        to: { type: 'string' },
        text: { type: 'string' },
        confirm: { type: 'boolean' },
        consentConfirmed: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
] as const;

export class FeatherWaMcpHandler {
  private readonly client: FeatherWaClient;

  constructor(client: FeatherWaClient) {
    this.client = client;
  }

  public async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (req.id === undefined) {
      return null;
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'featherwa-mcp', version: '0.1.0-beta.1' },
        },
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: { tools: MCP_TOOLS },
      };
    }

    if (req.method === 'tools/call') {
      const rawName = req.params?.['name'];
      const name = typeof rawName === 'string' ? rawName : '';
      const args = (req.params?.['arguments'] as Record<string, unknown> | undefined) ?? {};
      return this.callTool(req.id, name, args);
    }

    return {
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  private async callTool(
    id: string | number | null,
    name: string,
    args: Record<string, unknown>,
  ): Promise<JsonRpcResponse> {
    try {
      if (name === 'list_sessions') {
        const sessions = await this.client.listSessions();
        const sanitized = sessions.map((s) => ({
          id: s.id,
          label: s.label,
          status: s.status,
          updatedAt: s.updatedAt,
        }));
        return toolResult(id, sanitized);
      }

      if (name === 'get_session_status') {
        const parsed = getStatusArgs.parse(args);
        const s = await this.client.getSession(parsed.sessionId);
        return toolResult(id, {
          id: s.id,
          label: s.label,
          status: s.status,
          updatedAt: s.updatedAt,
        });
      }

      if (name === 'get_webhook_stats') {
        const parsed = getStatusArgs.parse(args);
        const stats = await this.client.getWebhookStats(parsed.sessionId);
        return toolResult(id, stats);
      }

      if (name === 'send_message') {
        const parsed = sendMessageArgs.parse(args);
        if (!parsed.confirm || !parsed.consentConfirmed) {
          return toolError(
            id,
            'Explicit confirmation (confirm=true) and recipient consent (consentConfirmed=true) are required to send messages.',
          );
        }
        const receipt = await this.client.sendMessage(parsed.sessionId, {
          type: 'text',
          to: parsed.to,
          text: parsed.text,
          ...(parsed.idempotencyKey !== undefined ? { idempotencyKey: parsed.idempotencyKey } : {}),
        });
        return toolResult(id, receipt);
      }

      return toolError(id, `Unknown tool: ${name}`);
    } catch (err) {
      return toolError(id, err instanceof Error ? err.message : String(err));
    }
  }
}

function toolResult(id: string | number | null, payload: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: false,
    },
  };
}

function toolError(id: string | number | null, message: string): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: message }],
      isError: true,
    },
  };
}
