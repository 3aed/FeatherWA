import { createHash, randomBytes } from 'node:crypto';
import { HumanApprovalError, normalizeRecipientJid } from '@featherwa/shared';

export interface IssueHumanApprovalInput {
  readonly ownerId: string;
  readonly sessionId: string;
  readonly to: string;
  readonly text: string;
  readonly ttlMs?: number;
}

export interface IssuedHumanApproval {
  readonly approvalToken: string;
  readonly sessionId: string;
  readonly to: string;
  readonly payloadHash: string;
  readonly expiresAt: number;
}

export interface VerifyHumanApprovalInput {
  readonly ownerId: string;
  readonly sessionId: string;
  readonly to: string;
  readonly text: string;
}

interface StoredApprovalRecord {
  readonly ownerId: string;
  readonly sessionId: string;
  readonly to: string;
  readonly payloadHash: string;
  readonly expiresAt: number;
  used: boolean;
}

const DEFAULT_APPROVAL_TTL_MS = 120_000;
const MAX_APPROVAL_TTL_MS = 600_000;
const MAX_APPROVAL_RECORDS = 1_000;

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export class HumanApprovalStore {
  private readonly records = new Map<string, StoredApprovalRecord>();

  public issue(input: IssueHumanApprovalInput): IssuedHumanApproval {
    const normalizedTo = normalizeRecipientJid(input.to);
    const ttlMs = Math.min(
      MAX_APPROVAL_TTL_MS,
      Math.max(5_000, input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS),
    );
    const now = Date.now();
    this.pruneExpired(now);

    if (this.records.size >= MAX_APPROVAL_RECORDS) {
      const oldestKey = this.records.keys().next().value;
      if (oldestKey !== undefined) {
        this.records.delete(oldestKey);
      }
    }

    const token = randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(token);
    const payloadHash = sha256Hex(input.text);
    const expiresAt = now + ttlMs;

    this.records.set(tokenHash, {
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      to: normalizedTo,
      payloadHash,
      expiresAt,
      used: false,
    });

    return {
      approvalToken: token,
      sessionId: input.sessionId,
      to: normalizedTo,
      payloadHash,
      expiresAt,
    };
  }

  public consume(token: string, expected: VerifyHumanApprovalInput): void {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      throw new HumanApprovalError(
        'Human approval token is required',
        'HUMAN_APPROVAL_REQUIRED',
        403,
      );
    }

    const tokenHash = sha256Hex(trimmed);
    const record = this.records.get(tokenHash);
    if (record === undefined) {
      throw new HumanApprovalError(
        'Invalid or unknown human approval token',
        'HUMAN_APPROVAL_INVALID',
        403,
      );
    }

    if (record.used) {
      throw new HumanApprovalError(
        'Human approval token has already been used',
        'HUMAN_APPROVAL_REPLAYED',
        409,
      );
    }

    const now = Date.now();
    if (now > record.expiresAt) {
      this.records.delete(tokenHash);
      throw new HumanApprovalError(
        'Human approval token has expired',
        'HUMAN_APPROVAL_EXPIRED',
        403,
      );
    }

    const normalizedTo = normalizeRecipientJid(expected.to);
    const payloadHash = sha256Hex(expected.text);

    if (
      record.ownerId !== expected.ownerId ||
      record.sessionId !== expected.sessionId ||
      record.to !== normalizedTo ||
      record.payloadHash !== payloadHash
    ) {
      throw new HumanApprovalError(
        'Human approval token does not match the requested session, recipient, or message',
        'HUMAN_APPROVAL_INVALID',
        403,
      );
    }

    record.used = true;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, record] of this.records.entries()) {
      if (nowMs > record.expiresAt) {
        this.records.delete(key);
      }
    }
  }
}
