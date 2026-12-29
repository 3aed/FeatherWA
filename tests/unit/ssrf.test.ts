import { describe, expect, it } from 'vitest';
import { assertSafeWebhookUrl, isPrivateOrReservedIp, ValidationError } from '@featherwa/shared';

describe('SSRF protection', () => {
  it('identifies private, loopback, link-local, and reserved IPs', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.10')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);

    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);
  });

  it('rejects unsafe webhook URLs and allows public IP URLs', async () => {
    await expect(assertSafeWebhookUrl('http://127.0.0.1:8080/hook')).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('http://localhost:3000/hook')).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(
      ValidationError,
    );
    await expect(assertSafeWebhookUrl('file:///etc/passwd')).rejects.toThrow(ValidationError);
    await expect(assertSafeWebhookUrl('https://user:pass@93.184.216.34/hook')).rejects.toThrow(
      ValidationError,
    );

    const valid = await assertSafeWebhookUrl('https://93.184.216.34/webhook');
    expect(valid.hostname).toBe('93.184.216.34');
  });
});
