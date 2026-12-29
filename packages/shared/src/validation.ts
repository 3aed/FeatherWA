import { z } from 'zod';

export const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{3,64}$/;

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
  FEATHERWA_WEBHOOK_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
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
    to: z.string().min(5).max(128),
    text: z.string().min(1).max(4096),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('image'),
    to: z.string().min(5).max(128),
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    caption: z.string().max(1024).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal('document'),
    to: z.string().min(5).max(128),
    mediaUrl: z.string().url(),
    mimeType: z.string().min(3).max(100),
    fileName: z.string().min(1).max(255).optional(),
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

/**
 * Parses `ownerId:apiKey,ownerId2:apiKey2` into a Map<apiKey, ownerId>.
 */
export function parseApiKeysMap(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
      throw new Error('Each FEATHERWA_API_KEYS entry must be formatted as ownerId:apiKey');
    }
    const ownerId = trimmed.slice(0, colonIdx).trim();
    const apiKey = trimmed.slice(colonIdx + 1).trim();
    map.set(apiKey, ownerId);
  }
  if (map.size === 0) {
    throw new Error('FEATHERWA_API_KEYS must contain at least one valid ownerId:apiKey pair');
  }
  return map;
}
