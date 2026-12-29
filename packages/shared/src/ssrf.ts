import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ValidationError } from './errors.js';

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost']);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    num = (num << 8) | octet;
  }
  return num >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Returns true if the given IPv4 or IPv6 address is private, loopback,
 * link-local, CGNAT, multicast, or otherwise non-routable.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const ipVersion = isIP(ip);
  if (ipVersion === 0) {
    return true;
  }

  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '10.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '127.0.0.0', 8) ||
      inCidr4(ipInt, '169.254.0.0', 16) ||
      inCidr4(ipInt, '172.16.0.0', 12) ||
      inCidr4(ipInt, '192.0.0.0', 24) ||
      inCidr4(ipInt, '192.0.2.0', 24) ||
      inCidr4(ipInt, '192.168.0.0', 16) ||
      inCidr4(ipInt, '198.18.0.0', 15) ||
      inCidr4(ipInt, '198.51.100.0', 24) ||
      inCidr4(ipInt, '203.0.113.0', 24) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    );
  }

  // IPv6 checks
  const stripped = ip.split('%')[0] ?? ip;
  if (stripped === '::' || stripped === '::1') {
    return true;
  }
  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (stripped.startsWith('::ffff:')) {
    const mapped = stripped.slice('::ffff:'.length);
    if (isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }
  // Unique local fc00::/7 (fc.. or fd..), link-local fe80::/10, multicast ff00::/8
  if (
    stripped.startsWith('fc') ||
    stripped.startsWith('fd') ||
    stripped.startsWith('fe8') ||
    stripped.startsWith('fe9') ||
    stripped.startsWith('fea') ||
    stripped.startsWith('feb') ||
    stripped.startsWith('ff')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates that a webhook URL uses http(s), has no embedded credentials,
 * does not target internal hostnames, and resolves exclusively to public IPs.
 */
export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ValidationError('Invalid webhook URL');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ValidationError('Webhook URL must use http or https protocol');
  }
  if (url.username !== '' || url.password !== '') {
    throw new ValidationError('Webhook URL must not contain embedded credentials');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    hostname.length === 0 ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new ValidationError('Webhook URL targets a blocked internal hostname');
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new ValidationError('Webhook URL targets a private or reserved IP address');
    }
    return url;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    throw new ValidationError('Webhook URL hostname could not be resolved');
  }

  if (records.length === 0) {
    throw new ValidationError('Webhook URL hostname resolved to no addresses');
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new ValidationError('Webhook URL resolves to a private or reserved IP address');
    }
  }

  return url;
}
