import { z } from 'zod';
import { ValidationError } from './errors.js';

export const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{3,64}$/;

/**
 * Normalizes and validates a WhatsApp recipient identifier:
 * - Phone numbers with or without leading '+' (e.g. "+15551234567", "15551234567")
 * - Phone JIDs with or without leading '+' (e.g. "+15551234567@s.whatsapp.net")
 * - LID JIDs (e.g. "1234567890@lid")
 * - Group JIDs (e.g. "1234567890-1610000000@g.us" or "120363000000000000@g.us")
 */
export function normalizeRecipientJid(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ValidationError('Recipient identifier cannot be empty');
  }

  const atIndex = trimmed.indexOf('@');
  if (atIndex === -1) {
    const digits = trimmed.replace(/[\s\-()]/g, '').replace(/^\+/, '');
    if (!/^\d{7,15}$/.test(digits)) {
      throw new ValidationError(
        'Invalid recipient phone number: expected 7-15 digits (optional leading +)',
      );
    }
    return `${digits}@s.whatsapp.net`;
  }

  if (trimmed.indexOf('@', atIndex + 1) !== -1) {
    throw new ValidationError('Invalid recipient JID format');
  }

  const userPart = trimmed.slice(0, atIndex);
  const domainPart = trimmed.slice(atIndex + 1).toLowerCase();

  if (domainPart === 's.whatsapp.net' || domainPart === 'c.us') {
    const digits = userPart.replace(/[\s\-()]/g, '').replace(/^\+/, '');
    if (!/^\d{7,15}$/.test(digits)) {
      throw new ValidationError(
        'Invalid WhatsApp user JID: expected 7-15 digits before @s.whatsapp.net',
      );
    }
    return `${digits}@s.whatsapp.net`;
  }

  if (domainPart === 'lid') {
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(userPart)) {
      throw new ValidationError('Invalid LID JID');
    }
    return `${userPart}@lid`;
  }

  if (domainPart === 'g.us') {
    if (!/^\d{5,32}(-\d{1,16})?$/.test(userPart)) {
      throw new ValidationError('Invalid group JID');
    }
    return `${userPart}@g.us`;
  }

  throw new ValidationError(`Unsupported recipient JID domain: "${domainPart}"`);
}

const recipientJidSchema = z.string().transform((val, ctx) => {
  try {
    return normalizeRecipientJid(val);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: err instanceof Error ? err.message : 'Invalid recipient identifier',
    });
    return z.NEVER;
  }
});

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  FEATHERWA_DB_PATH: z.string().min(1).default('./data/featherwa.db'),
  FEATHERWA_ENCRYPTION_KEY: z.string().min(32),
  FEATHERWA_API_KEYS: z.string().min(1).describe('Comma-separated list of ownerId:apiKey pairs'),
  FEATHERWA_MAX_SESSIONS: z.coerce.number().int().min(1).max(10000).default(50),
  FEATHERWA_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  FEATHERWA_WEBHOOK_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  FEATHERWA_WEBHOOK_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  FEATHERWA_WEBHOOK_ALLOWED_ORIGINS: z.string().default(''),
  FEATHERWA_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  FEATHERWA_ENABLE_DOCS_UI: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  FEATHERWA_HUMAN_APPROVAL_SECRET: z.string().default(''),
  FEATHERWA_APPROVAL_REQUIRED_API_KEYS: z.string().default(''),
  FEATHERWA_INBOUND_BUFFER_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const issueHumanApprovalSchema = z.object({
  sessionId: z.string().min(1),
  to: z.string().min(5),
  text: z.string().min(1).max(4096),
  ttlMs: z.number().int().min(5_000).max(600_000).optional(),
});

export type EnvConfig = z.infer<typeof envSchema>;

export const createSessionSchema = z.object({
  id: z
    .string()
    .regex(SESSION_ID_REGEX, 'Session id must be 3-64 alphanumeric, underscore, or hyphen chars'),
  label: z.string().min(1).max(120).optional(),
});

export const pairingCodeSchema = z.object({
  phoneNumber: z
    .string()
    .regex(/^\d{7,15}$/, 'phoneNumber must contain 7-15 digits without + or spaces'),
});

export const sendMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    to: recipientJidSchema,
    text: z.string().min(1).max(4096),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('image'),
    to: recipientJidSchema,
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    caption: z.string().max(1024).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('document'),
    to: recipientJidSchema,
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    fileName: z.string().min(1).max(255).optional(),
    caption: z.string().max(1024).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('audio'),
    to: recipientJidSchema,
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    ptt: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('video'),
    to: recipientJidSchema,
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    caption: z.string().max(1024).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
]);

export const upsertWebhookSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(16).max(256),
  events: z.array(z.string().min(1)).min(1).max(20).default(['*']),
  enabled: z.boolean().default(true),
});

const KNOWN_PLACEHOLDER_API_KEYS = new Set([
  'replace-with-strong-api-key',
  'changeme',
  'secret',
  'admin',
  'test',
  'password',
  'ci-secret-key',
]);

/**
 * Parses `ownerId:apiKey,ownerId2:apiKey2` into a Map<apiKey, ownerId>.
 * Rejects empty values, known insecure placeholders, and keys under 16 chars.
 */
export function parseApiKeysMap(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
      throw new ValidationError(
        'Each FEATHERWA_API_KEYS entry must be formatted as ownerId:apiKey',
      );
    }
    const ownerId = trimmed.slice(0, colonIdx).trim();
    const apiKey = trimmed.slice(colonIdx + 1).trim();
    if (KNOWN_PLACEHOLDER_API_KEYS.has(apiKey.toLowerCase()) || apiKey.length < 16) {
      throw new ValidationError(
        `API key for "${ownerId}" is insecure (must be >= 16 chars and not a placeholder)`,
      );
    }
    map.set(apiKey, ownerId);
  }
  if (map.size === 0) {
    throw new ValidationError(
      'FEATHERWA_API_KEYS must contain at least one valid ownerId:apiKey pair',
    );
  }
  return map;
}

/**
 * Lists existing API keys whose outbound requests must be human-approved.
 * Reject unknown keys to avoid silently disabling a configured security policy.
 */
export function parseApprovalRequiredApiKeys(
  raw: string,
  apiKeys: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const restricted = new Set<string>();
  for (const entry of raw.split(',')) {
    const key = entry.trim();
    if (!key) continue;
    if (!apiKeys.has(key)) {
      throw new ValidationError('FEATHERWA_APPROVAL_REQUIRED_API_KEYS contains an unknown API key');
    }
    restricted.add(key);
  }
  return restricted;
}

/**
 * Parses comma-separated exact webhook origins (e.g. "http://localhost:5678,http://n8n:5678").
 * Empty by default; only exact scheme + hostname + port matches are permitted.
 */
export function parseAllowedWebhookOrigins(raw: string): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new ValidationError(`Invalid FEATHERWA_WEBHOOK_ALLOWED_ORIGINS entry: "${trimmed}"`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ValidationError(
        `FEATHERWA_WEBHOOK_ALLOWED_ORIGINS entry must use http or https: "${trimmed}"`,
      );
    }
    if (url.username !== '' || url.password !== '') {
      throw new ValidationError('Allowed webhook origin must not contain credentials');
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    origins.add(`${url.protocol}//${hostname}:${port}`);
  }
  return origins;
}
