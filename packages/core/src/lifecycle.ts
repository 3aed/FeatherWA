import {
  InvalidStateTransitionError,
  VALID_STATE_TRANSITIONS,
  type Logger,
  type SessionStatus,
} from '@featherwa/shared';

export interface ReconnectPolicy {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}

const DEFAULT_RECONNECT_POLICY: ReconnectPolicy = {
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  maxAttempts: 5,
};

/**
 * Enforces deterministic session state transitions, exponential reconnect backoff,
 * and prevents duplicate concurrent connection attempts per session.
 */
export class ConnectionLifecycleManager {
  private readonly policy: ReconnectPolicy;
  private readonly logger: Logger;
  private readonly reconnectAttempts = new Map<string, number>();
  private readonly reconnectTimers = new Map<string, NodeJS.Timeout>();
  private readonly activeLocks = new Set<string>();
  private totalReconnectsScheduled = 0;

  constructor(logger: Logger, policy: ReconnectPolicy = DEFAULT_RECONNECT_POLICY) {
    this.logger = logger.child({ component: 'ConnectionLifecycleManager' });
    this.policy = policy;
  }

  public canTransition(from: SessionStatus, to: SessionStatus): boolean {
    if (from === to) {
      return true;
    }
    return VALID_STATE_TRANSITIONS[from].includes(to);
  }

  public assertTransition(sessionId: string, from: SessionStatus, to: SessionStatus): void {
    if (!this.canTransition(from, to)) {
      throw new InvalidStateTransitionError(sessionId, from, to);
    }
  }

  public tryAcquireLock(sessionId: string): boolean {
    if (this.activeLocks.has(sessionId)) {
      return false;
    }
    this.activeLocks.add(sessionId);
    return true;
  }

  public releaseLock(sessionId: string): void {
    this.activeLocks.delete(sessionId);
  }

  public resetAttempts(sessionId: string): void {
    this.reconnectAttempts.delete(sessionId);
    this.cancelReconnect(sessionId);
  }

  public getAttempts(sessionId: string): number {
    return this.reconnectAttempts.get(sessionId) ?? 0;
  }

  public getTotalReconnects(): number {
    return this.totalReconnectsScheduled;
  }

  public computeBackoffMs(attempt: number): number {
    const exponential = Math.min(
      this.policy.maxDelayMs,
      this.policy.baseDelayMs * Math.pow(2, attempt),
    );
    const jitter = Math.floor(Math.random() * Math.min(500, exponential * 0.2));
    return exponential + jitter;
  }

  /**
   * Schedules a reconnect callback with exponential backoff.
   * Returns false if maxAttempts has been exceeded.
   */
  public scheduleReconnect(sessionId: string, callback: () => void): boolean {
    const attempt = this.getAttempts(sessionId);
    if (attempt >= this.policy.maxAttempts) {
      this.logger.warn({ sessionId, attempt }, 'Max reconnect attempts reached');
      return false;
    }

    this.cancelReconnect(sessionId);
    this.reconnectAttempts.set(sessionId, attempt + 1);
    this.totalReconnectsScheduled += 1;
    const delayMs = this.computeBackoffMs(attempt);

    this.logger.info({ sessionId, attempt: attempt + 1, delayMs }, 'Scheduling session reconnect');
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(sessionId);
      callback();
    }, delayMs);
    timer.unref();
    this.reconnectTimers.set(sessionId, timer);
    return true;
  }

  public cancelReconnect(sessionId: string): void {
    const existing = this.reconnectTimers.get(sessionId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.reconnectTimers.delete(sessionId);
    }
  }

  public dispose(): void {
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    this.reconnectAttempts.clear();
    this.activeLocks.clear();
  }
}
