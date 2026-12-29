export function getOpenApiSpec(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'FeatherWA API',
      version: '0.1.0-beta.1',
      description:
        'Lightweight, browserless, multi-session WhatsApp automation engine built on Baileys.',
      license: {
        name: 'MIT',
      },
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        ApiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
        },
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: { type: 'object' },
              },
            },
          },
        },
        Session: {
          type: 'object',
          required: ['id', 'ownerId', 'status', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string' },
            ownerId: { type: 'string' },
            label: { type: 'string' },
            status: {
              type: 'string',
              enum: [
                'created',
                'connecting',
                'awaiting_qr',
                'connected',
                'reconnecting',
                'disconnected',
                'logged_out',
                'failed',
              ],
            },
            jid: { type: 'string' },
            lastError: { type: 'string' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
          },
        },
        SendMessageRequest: {
          oneOf: [
            {
              type: 'object',
              required: ['type', 'to', 'text'],
              properties: {
                type: { const: 'text' },
                to: { type: 'string' },
                text: { type: 'string' },
                idempotencyKey: { type: 'string' },
              },
            },
            {
              type: 'object',
              required: ['type', 'to', 'mediaUrl', 'mimeType'],
              properties: {
                type: { enum: ['image', 'document', 'audio', 'video'] },
                to: { type: 'string' },
                mediaUrl: { type: 'string', format: 'uri' },
                mimeType: { type: 'string' },
                fileName: { type: 'string' },
                caption: { type: 'string' },
                ptt: { type: 'boolean' },
                idempotencyKey: { type: 'string' },
              },
            },
          ],
        },
        UpsertWebhookRequest: {
          type: 'object',
          required: ['url', 'secret'],
          properties: {
            url: { type: 'string', format: 'uri' },
            secret: { type: 'string', minLength: 16 },
            events: { type: 'array', items: { type: 'string' } },
            enabled: { type: 'boolean' },
          },
        },
      },
    },
    security: [{ ApiKeyHeader: [] }, { BearerAuth: [] }],
    paths: {
      '/health': {
        get: {
          summary: 'Health check',
          security: [],
          responses: { '200': { description: 'Server health and resource snapshot' } },
        },
      },
      '/ready': {
        get: {
          summary: 'Readiness check',
          security: [],
          responses: {
            '200': { description: 'Storage ready' },
            '503': { description: 'Storage unavailable' },
          },
        },
      },
      '/metrics': {
        get: {
          summary: 'Prometheus metrics (authenticated)',
          responses: { '200': { description: 'Prometheus text exposition' } },
        },
      },
      '/v1/openapi.json': {
        get: {
          summary: 'OpenAPI 3.1 specification',
          security: [],
          responses: { '200': { description: 'OpenAPI 3.1 JSON document' } },
        },
      },
      '/v1/sessions': {
        get: {
          summary: 'List owned sessions',
          responses: { '200': { description: 'List of sessions' } },
        },
        post: {
          summary: 'Create a session',
          responses: { '201': { description: 'Created session' } },
        },
      },
      '/v1/sessions/{id}': {
        get: {
          summary: 'Get session status',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Session details' } },
        },
        delete: {
          summary: 'Delete session and encrypted auth state',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Deleted' } },
        },
      },
      '/v1/sessions/{id}/connect': {
        post: {
          summary: 'Connect session',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Session connecting/connected' } },
        },
      },
      '/v1/sessions/{id}/disconnect': {
        post: {
          summary: 'Disconnect session',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Session disconnected' } },
        },
      },
      '/v1/sessions/{id}/logout': {
        post: {
          summary: 'Logout session and clear auth credentials',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Session logged out' } },
        },
      },
      '/v1/sessions/{id}/qr': {
        get: {
          summary: 'Get active QR code payload for pairing',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'QR payload and expiresAt' },
            '404': { description: 'No active QR code' },
          },
        },
      },
      '/v1/sessions/{id}/pair': {
        post: {
          summary: 'Request phone pairing code',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Pairing code' } },
        },
      },
      '/v1/sessions/{id}/events': {
        get: {
          summary: 'Server-Sent Events stream for session events',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'SSE stream' } },
        },
      },
      '/v1/sessions/{id}/messages': {
        post: {
          summary: 'Send text, image, document, audio, or video message',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SendMessageRequest' },
              },
            },
          },
          responses: { '202': { description: 'Message accepted for delivery' } },
        },
      },
      '/v1/sessions/{id}/webhook': {
        put: {
          summary: 'Configure or update session webhook',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpsertWebhookRequest' },
              },
            },
          },
          responses: { '200': { description: 'Webhook saved' } },
        },
        delete: {
          summary: 'Delete session webhook',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Webhook deleted' } },
        },
      },
      '/v1/sessions/{id}/webhook/stats': {
        get: {
          summary: 'Get durable webhook delivery counts for session',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Delivery statistics' } },
        },
      },
      '/v1/sessions/{id}/webhook/dead-letters': {
        get: {
          summary: 'List dead-lettered webhook deliveries for session',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Dead-lettered deliveries' } },
        },
      },
    },
  };
}
