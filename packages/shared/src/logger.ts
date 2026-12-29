import pino, { type Logger } from 'pino';

export interface LoggerOptions {
  readonly level?: string;
  readonly name?: string;
}

const REDACT_PATHS = [
  'apiKey',
  '*.apiKey',
  'x-api-key',
  '*.x-api-key',
  'token',
  '*.token',
  'qr',
  '*.qr',
  'encryptionKey',
  '*.encryptionKey',
  'secret',
  '*.secret',
  'webhookSecret',
  '*.webhookSecret',
  'authorization',
  '*.authorization',
  'headers.authorization',
  'headers["x-api-key"]',
  'headers.cookie',
  'creds',
  '*.creds',
  'keys',
  '*.keys',
  'noiseKey',
  '*.noiseKey',
  'signedIdentityKey',
  '*.signedIdentityKey',
];

export function createLogger(options: LoggerOptions = {}): Logger {
  return pino({
    name: options.name ?? 'featherwa',
    level: options.level ?? 'info',
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type { Logger };
