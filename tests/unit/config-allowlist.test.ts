import { describe, expect, it } from 'vitest';
import {
  assertSafeWebhookUrl,
  parseAllowedWebhookOrigins,
  parseApprovalRequiredApiKeys,
  parseApiKeysMap,
  parseEncryptionKey,
  ValidationError,
} from '@featherwa/shared';

describe('Secure config defaults & opt-in local webhook allowlist', () => {
  it('rejects insecure example encryption keys and placeholder API keys', () => {
    expect(() =>
      parseEncryptionKey('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    ).toThrow(ValidationError);
    expect(() =>
      parseEncryptionKey('0000000000000000000000000000000000000000000000000000000000000000'),
    ).toThrow(ValidationError);

    expect(() => parseApiKeysMap('t1:replace-with-strong-api-key')).toThrow(ValidationError);
    expect(() => parseApiKeysMap('t1:ci-secret-key')).toThrow(ValidationError);
    expect(() => parseApiKeysMap('t1:short')).toThrow(ValidationError);
  });

  it('validates explicit per-key approval policy without changing unrestricted keys', () => {
    const keys = parseApiKeysMap('tenant:restricted-key-1234,tenant:automation-key-1234');
    expect([...parseApprovalRequiredApiKeys('restricted-key-1234', keys)]).toEqual([
      'restricted-key-1234',
    ]);
    expect(parseApprovalRequiredApiKeys('', keys).size).toBe(0);
    expect(() => parseApprovalRequiredApiKeys('unknown-key', keys)).toThrow(ValidationError);
  });

  it('enforces exact origin matching on FEATHERWA_WEBHOOK_ALLOWED_ORIGINS while blocking metadata', async () => {
    const empty = parseAllowedWebhookOrigins('');
    await expect(assertSafeWebhookUrl('http://127.0.0.1:5678/webhook', empty)).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('http://localhost:5678/webhook', empty)).rejects.toThrow(
      ValidationError,
    );

    const allowed = parseAllowedWebhookOrigins('http://localhost:5678,http://127.0.0.1:8080');
    const ok1 = await assertSafeWebhookUrl('http://localhost:5678/webhook/n8n', allowed);
    expect(ok1.hostname).toBe('localhost');
    const ok2 = await assertSafeWebhookUrl('http://127.0.0.1:8080/hook', allowed);
    expect(ok2.hostname).toBe('127.0.0.1');

    // Different port or scheme must still be rejected
    await expect(assertSafeWebhookUrl('http://localhost:9999/hook', allowed)).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('https://localhost:5678/hook', allowed)).rejects.toThrow(
      ValidationError,
    );

    // Cloud metadata & unspecified IPs remain strictly blocked even if allowlisted
    const badAllow = parseAllowedWebhookOrigins('http://169.254.169.254,http://0.0.0.0:8080');
    await expect(
      assertSafeWebhookUrl('http://169.254.169.254/latest/meta-data', badAllow),
    ).rejects.toThrow(ValidationError);
    await expect(assertSafeWebhookUrl('http://0.0.0.0:8080/hook', badAllow)).rejects.toThrow(
      ValidationError,
    );
    await expect(
      assertSafeWebhookUrl('http://[::ffff:169.254.169.254]/latest/meta-data', badAllow),
    ).rejects.toThrow(ValidationError);
  });
});
