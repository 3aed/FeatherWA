import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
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

  const stripped = ip.split('%')[0] ?? ip;
  if (stripped === '::' || stripped === '::1') {
    return true;
  }
  if (stripped.startsWith('::ffff:')) {
    const mapped = stripped.slice('::ffff:'.length);
    if (isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }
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

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface OutboundUrlOptions {
  readonly allowedOrigins?: ReadonlySet<string>;
}

/**
 * Returns true if the IP is cloud metadata (169.254.0.0/16), unspecified (0.0.0.0/8, ::),
 * CGNAT, multicast, link-local IPv6, or other always-blocked reserved ranges.
 */
export function isAlwaysBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const ipVersion = isIP(ip);
  if (ipVersion === 0) return true;

  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '169.254.0.0', 16) ||
      inCidr4(ipInt, '192.0.0.0', 24) ||
      inCidr4(ipInt, '192.0.2.0', 24) ||
      inCidr4(ipInt, '198.18.0.0', 15) ||
      inCidr4(ipInt, '198.51.100.0', 24) ||
      inCidr4(ipInt, '203.0.113.0', 24) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    );
  }

  const stripped = ip.split('%')[0] ?? ip;
  if (stripped === '::') return true;
  if (stripped.startsWith('::ffff:')) {
    const mapped = stripped.slice('::ffff:'.length);
    return isIP(mapped) === 4 ? isAlwaysBlockedIp(mapped) : true;
  }
  return (
    stripped.startsWith('fe8') ||
    stripped.startsWith('fe9') ||
    stripped.startsWith('fea') ||
    stripped.startsWith('feb') ||
    stripped.startsWith('ff')
  );
}

/**
 * Validates that an outbound URL uses http(s), has no embedded credentials,
 * does not target internal hostnames (unless exact origin is allowlisted),
 * and resolves exclusively to permitted IPs.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options?: OutboundUrlOptions,
): Promise<{
  url: URL;
  addresses: ResolvedAddress[];
}> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ValidationError('Invalid outbound URL');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ValidationError('Outbound URL must use http or https protocol');
  }
  if (url.username !== '' || url.password !== '') {
    throw new ValidationError('Outbound URL must not contain embedded credentials');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');
  const normalizedOrigin = `${url.protocol}//${hostname}:${effectivePort}`;
  const isAllowlisted = options?.allowedOrigins?.has(normalizedOrigin) === true;

  if (
    hostname.length === 0 ||
    (!isAllowlisted &&
      (BLOCKED_HOSTNAMES.has(hostname) ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal')))
  ) {
    throw new ValidationError('Outbound URL targets a blocked internal hostname');
  }

  const checkIp = (ip: string): boolean =>
    isAllowlisted ? isAlwaysBlockedIp(ip) : isPrivateOrReservedIp(ip);

  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    if (checkIp(hostname)) {
      throw new ValidationError('Outbound URL targets a blocked IP address');
    }
    return {
      url,
      addresses: [{ address: hostname, family: ipVersion as 4 | 6 }],
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    throw new ValidationError('Outbound URL hostname could not be resolved');
  }

  if (records.length === 0) {
    throw new ValidationError('Outbound URL hostname resolved to no addresses');
  }

  const validated: ResolvedAddress[] = [];
  for (const record of records) {
    if (checkIp(record.address)) {
      throw new ValidationError('Outbound URL resolves to a blocked IP address');
    }
    validated.push({
      address: record.address,
      family: record.family === 6 ? 6 : 4,
    });
  }

  return { url, addresses: validated };
}

export async function assertSafeWebhookUrl(
  rawUrl: string,
  allowedOrigins?: ReadonlySet<string>,
): Promise<URL> {
  const { url } = await assertSafeOutboundUrl(
    rawUrl,
    allowedOrigins !== undefined ? { allowedOrigins } : undefined,
  );
  return url;
}

/**
 * Creates a DNS lookup function pinned to pre-validated public IP addresses,
 * preventing DNS-rebinding TOCTOU races while preserving TLS SNI & cert verification.
 */
function createPinnedLookup(addresses: readonly ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const first = addresses[0];
    if (first === undefined) {
      callback(new ValidationError('No validated addresses available'), '', 4);
      return;
    }
    if (typeof options === 'object' && options !== null && options.all === true) {
      callback(
        null,
        addresses.map((a) => ({ address: a.address, family: a.family })),
      );
      return;
    }
    callback(null, first.address, first.family);
  };
}

export interface SafeHttpOptions {
  readonly method: 'GET' | 'POST';
  readonly headers?: Record<string, string>;
  readonly body?: string | Buffer;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly allowedOrigins?: ReadonlySet<string>;
}

export interface SafeHttpResponse {
  readonly statusCode: number;
  readonly body: Buffer;
}

/**
 * Executes an SSRF-safe HTTP/HTTPS request:
 * - Resolves & validates all DNS IPs before connecting
 * - Pins the socket to the validated IP while preserving TLS hostname checks
 * - Blocks 3xx redirects
 * - Enforces streaming response byte limits and releases sockets deterministically
 */
export async function safeHttpRequest(
  rawUrl: string,
  options: SafeHttpOptions,
): Promise<SafeHttpResponse> {
  const { url, addresses } = await assertSafeOutboundUrl(
    rawUrl,
    options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : undefined,
  );
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxResponseBytes = options.maxResponseBytes ?? 65_536;
  const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise<SafeHttpResponse>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = requestFn(
      url,
      {
        method: options.method,
        headers: options.headers,
        lookup: createPinnedLookup(addresses),
        timeout: timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          fail(new ValidationError(`Outbound HTTP redirect (${statusCode}) is blocked`));
          return;
        }

        const contentLength = res.headers['content-length'];
        if (contentLength !== undefined && Number(contentLength) > maxResponseBytes) {
          res.resume();
          fail(
            new ValidationError(`Response exceeds max allowed size (${maxResponseBytes} bytes)`),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > maxResponseBytes) {
            res.destroy();
            fail(
              new ValidationError(`Response exceeded max allowed size (${maxResponseBytes} bytes)`),
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode,
            body: Buffer.concat(chunks, totalBytes),
          });
        });

        res.on('error', (err) => fail(err));
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => fail(err));

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

export async function safeFetchMediaBytes(
  rawUrl: string,
  maxBytes = 10 * 1024 * 1024,
  timeoutMs = 15_000,
): Promise<Buffer> {
  const response = await safeHttpRequest(rawUrl, {
    method: 'GET',
    timeoutMs,
    maxResponseBytes: maxBytes,
  });
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new ValidationError(`Media download failed with HTTP ${response.statusCode}`);
  }
  return response.body;
}
