import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  computeHmacSha256,
  constantTimeEqual,
  decryptAes256Gcm,
  encryptAes256Gcm,
  parseEncryptionKey,
  verifyHmacSha256,
} from '@featherwa/shared';

describe('crypto utilities', () => {
  it('parses 64-char hex and base64 32-byte keys', () => {
    const raw = randomBytes(32);
    const fromHex = parseEncryptionKey(raw.toString('hex'));
    const fromB64 = parseEncryptionKey(raw.toString('base64'));
    expect(fromHex.equals(raw)).toBe(true);
    expect(fromB64.equals(raw)).toBe(true);
  });

  it('rejects invalid key lengths', () => {
    expect(() => parseEncryptionKey('too-short')).toThrow();
  });

  it('encrypts and decrypts with AES-256-GCM and enforces AAD', () => {
    const key = randomBytes(32);
    const plaintext = JSON.stringify({ noiseKey: 'secret-value' });
    const encrypted = encryptAes256Gcm(plaintext, key, 'creds:session-a');

    expect(encrypted.toString('utf8')).not.toContain('secret-value');
    const decrypted = decryptAes256Gcm(encrypted, key, 'creds:session-a').toString('utf8');
    expect(decrypted).toBe(plaintext);

    // Cross-session AAD must fail authentication
    expect(() => decryptAes256Gcm(encrypted, key, 'creds:session-b')).toThrow();
  });

  it('computes and verifies HMAC-SHA256 signatures in constant time', () => {
    const secret = 'super-secret-webhook-key';
    const payload = '{"event":"session.status"}';
    const sig = computeHmacSha256(payload, secret);

    expect(verifyHmacSha256(payload, secret, sig)).toBe(true);
    expect(verifyHmacSha256(payload, 'wrong-secret', sig)).toBe(false);
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});
