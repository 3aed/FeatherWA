import {
  verifyWebhookSignature,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
  type ResourceSnapshot,
  type SessionPublicInfo,
  type WebhookDeliveryStats,
} from '@featherwa/shared';

export class FeatherWaApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'FeatherWaApiError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface FeatherWaClientOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
}

export interface WebhookSubscriptionInput {
  readonly url: string;
  readonly secret: string;
  readonly events?: readonly string[];
  readonly enabled?: boolean;
}

export class FeatherWaClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: FeatherWaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  public static verifyWebhookSignature = verifyWebhookSignature;

  public async health(): Promise<{
    status: string;
    uptimeSeconds: number;
    resources: ResourceSnapshot;
  }> {
    return this.request('GET', '/health');
  }

  public async ready(): Promise<{ status: string; storage: string }> {
    return this.request('GET', '/ready');
  }

  public async createSession(id: string, label?: string): Promise<SessionPublicInfo> {
    const res = await this.request<{ session: SessionPublicInfo }>('POST', '/v1/sessions', {
      id,
      ...(label !== undefined ? { label } : {}),
    });
    return res.session;
  }

  public async listSessions(): Promise<SessionPublicInfo[]> {
    const res = await this.request<{ sessions: SessionPublicInfo[] }>('GET', '/v1/sessions');
    return res.sessions;
  }

  public async getSession(id: string): Promise<SessionPublicInfo> {
    const res = await this.request<{ session: SessionPublicInfo }>(
      'GET',
      `/v1/sessions/${encodeURIComponent(id)}`,
    );
    return res.session;
  }

  public async connectSession(id: string): Promise<SessionPublicInfo> {
    const res = await this.request<{ session: SessionPublicInfo }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(id)}/connect`,
    );
    return res.session;
  }

  public async disconnectSession(id: string): Promise<SessionPublicInfo> {
    const res = await this.request<{ session: SessionPublicInfo }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(id)}/disconnect`,
    );
    return res.session;
  }

  public async logoutSession(id: string): Promise<SessionPublicInfo> {
    const res = await this.request<{ session: SessionPublicInfo }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(id)}/logout`,
    );
    return res.session;
  }

  public async deleteSession(id: string): Promise<boolean> {
    const res = await this.request<{ deleted: boolean }>(
      'DELETE',
      `/v1/sessions/${encodeURIComponent(id)}`,
    );
    return res.deleted;
  }

  public async getSessionQr(id: string): Promise<{ qr: string; expiresAt: number }> {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(id)}/qr`);
  }

  public async requestPairingCode(id: string, phoneNumber: string): Promise<string> {
    const res = await this.request<{ pairingCode: string }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(id)}/pair`,
      { phoneNumber },
    );
    return res.pairingCode;
  }

  public async sendMessage(
    sessionId: string,
    message: OutboundMessage,
    options?: { readonly requireHumanApproval?: boolean; readonly approvalToken?: string },
  ): Promise<MessageReceipt> {
    const headers: Record<string, string> = {};
    if (options?.requireHumanApproval === true) {
      headers['x-featherwa-require-approval'] = 'true';
    }
    if (options?.approvalToken !== undefined) {
      headers['x-featherwa-approval-token'] = options.approvalToken;
    }
    const res = await this.request<{ receipt: MessageReceipt }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
      message,
      message.idempotencyKey !== undefined,
      headers,
    );
    return res.receipt;
  }

  public async getRecentInboundMessages(
    sessionId: string,
    limit = 20,
  ): Promise<{
    trustLevel: string;
    warning: string;
    sessionId: string;
    count: number;
    messages: Array<{
      messageId: string;
      sessionId: string;
      from: string;
      isGroup: boolean;
      type: string;
      text: string;
      timestamp: number;
    }>;
  }> {
    const clamped = Math.min(50, Math.max(1, Math.floor(limit)));
    return this.request(
      'GET',
      `/v1/sessions/${encodeURIComponent(sessionId)}/inbound-messages?limit=${clamped}`,
    );
  }

  public async upsertWebhook(
    sessionId: string,
    input: WebhookSubscriptionInput,
  ): Promise<{ sessionId: string; url: string; events: string[]; enabled: boolean }> {
    const res = await this.request<{
      webhook: { sessionId: string; url: string; events: string[]; enabled: boolean };
    }>('PUT', `/v1/sessions/${encodeURIComponent(sessionId)}/webhook`, input);
    return res.webhook;
  }

  public async deleteWebhook(sessionId: string): Promise<boolean> {
    const res = await this.request<{ deleted: boolean }>(
      'DELETE',
      `/v1/sessions/${encodeURIComponent(sessionId)}/webhook`,
    );
    return res.deleted;
  }

  public async getWebhookStats(sessionId: string): Promise<WebhookDeliveryStats> {
    const res = await this.request<{ stats: WebhookDeliveryStats }>(
      'GET',
      `/v1/sessions/${encodeURIComponent(sessionId)}/webhook/stats`,
    );
    return res.stats;
  }

  public async subscribeEvents(
    sessionId: string,
    onEvent: (event: ProviderEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(`${this.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/events`, {
      headers: { 'x-api-key': this.apiKey },
      ...(signal !== undefined ? { signal } : {}),
    });
    if (!res.ok || res.body === null) {
      throw new FeatherWaApiError(`SSE connection failed (${res.status})`, res.status, 'SSE_ERROR');
    }
    const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload.length > 0 && payload !== '{}') {
            onEvent(JSON.parse(payload) as ProviderEvent);
          }
        }
      }
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotent = method === 'GET',
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const attempts = idempotent ? this.maxRetries + 1 : 1;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      timer.unref?.();

      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          method,
          headers: {
            'x-api-key': this.apiKey,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...(extraHeaders ?? {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
        });

        const text = await res.text();
        const parsed = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};

        if (!res.ok) {
          const errObj = parsed['error'] as
            { code?: string; message?: string; details?: Record<string, unknown> } | undefined;
          const apiErr = new FeatherWaApiError(
            errObj?.message ?? `HTTP ${res.status}`,
            res.status,
            errObj?.code ?? 'HTTP_ERROR',
            errObj?.details,
          );
          if (idempotent && (res.status === 429 || res.status >= 500) && attempt + 1 < attempts) {
            lastError = apiErr;
            await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
            continue;
          }
          throw apiErr;
        }

        return parsed as T;
      } catch (err) {
        if (err instanceof FeatherWaApiError) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        if (!idempotent || attempt + 1 >= attempts) {
          throw lastError;
        }
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new Error('Request failed');
  }
}
