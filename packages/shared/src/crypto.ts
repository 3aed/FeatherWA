import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { ValidationError } from './errors.js';

const ENCRYPTION_VERSION = 1;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

const KNOWN_INSECURE_HEX_KEYS = new Set([
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
]);

/**
 * Parses a 32-byte encryption key from a 64-char hex string or base64 string.
 * Rejects known example keys and degenerate all-same-byte keys.
 */
export function parseEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    if (KNOWN_INSECURE_HEX_KEYS.has(trimmed.toLowerCase())) {
      throw new ValidationError(
        'FEATHERWA_ENCRYPTION_KEY uses a known insecure example key; generate a random 32-byte key',
      );
    }
    key = Buffer.from(trimmed, 'hex');
  } else {
    const b64 = Buffer.from(trimmed, 'base64');
    if (b64.length === KEY_LENGTH) {
      key = b64;
    }
  }
  if (key === null) {
    throw new ValidationError(
      'FEATHERWA_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex chars or base64',
    );
  }
  // Reject all-zeros or uniform repeated-byte keys
  const firstByte = key[0];
  if (key.every((b) => b === firstByte)) {
    throw new ValidationError('FEATHERWA_ENCRYPTION_KEY must not be a uniform repeated-byte key');
  }
  return key;
}

/**
 * Encrypts plaintext using AES-256-GCM.
 * Output format: [version:1B][iv:12B][authTag:16B][ciphertext:NB]
 */
export function encryptAes256Gcm(plaintext: Buffer | string, key: Buffer, aad?: string): Buffer {
  if (key.length !== KEY_LENGTH) {
    throw new ValidationError(`Invalid AES-256-GCM key length: expected ${KEY_LENGTH} bytes`);
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_LENGTH });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const input = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([Buffer.from([ENCRYPTION_VERSION]), iv, authTag, encrypted]);
}

/**
 * Decrypts a payload produced by encryptAes256Gcm.
 */
export function decryptAes256Gcm(payload: Buffer, key: Buffer, aad?: string): Buffer {
  if (key.length !== KEY_LENGTH) {
    throw new ValidationError(`Invalid AES-256-GCM key length: expected ${KEY_LENGTH} bytes`);
  }
  const headerLength = 1 + IV_LENGTH + AUTH_TAG_LENGTH;
  if (payload.length < headerLength) {
    throw new ValidationError('Encrypted payload is truncated');
  }
  const version = payload[0];
  if (version !== ENCRYPTION_VERSION) {
    throw new ValidationError(`Unsupported encryption payload version: ${String(version)}`);
  }

  const iv = payload.subarray(1, 1 + IV_LENGTH);
  const authTag = payload.subarray(1 + IV_LENGTH, headerLength);
  const ciphertext = payload.subarray(headerLength);

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_LENGTH });
  if (aad !== undefined) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function computeHmacSha256(payload: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyHmacSha256(
  payload: string | Buffer,
  secret: string,
  signatureHex: string,
): boolean {
  const expected = computeHmacSha256(payload, secret);
  return constantTimeEqual(expected, signatureHex);
}

/**
 * Verifies a FeatherWA webhook signature (`sha256=<hex>`) and enforces
 * a replay-protection timestamp window (default 5 minutes).
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer,
  secret: string,
  signatureHeader: string,
  timestampHeader: string,
  maxSkewMs = 300_000,
  nowMs = Date.now(),
): boolean {
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > maxSkewMs) {
    return false;
  }
  const normalizedSig = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length)
    : signatureHeader;
  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  return verifyHmacSha256(`${timestampHeader}.${bodyStr}`, secret, normalizedSig);
}

export function constantTimeEqual(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}
