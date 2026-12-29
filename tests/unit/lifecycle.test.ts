import { describe, expect, it } from 'vitest';
import { createLogger, InvalidStateTransitionError } from '@featherwa/shared';
import { ConnectionLifecycleManager } from '@featherwa/core';

describe('ConnectionLifecycleManager', () => {
  const logger = createLogger({ level: 'silent' });

  it('enforces valid and invalid session state transitions', () => {
    const lifecycle = new ConnectionLifecycleManager(logger);

    expect(lifecycle.canTransition('created', 'connecting')).toBe(true);
    expect(lifecycle.canTransition('connecting', 'awaiting_qr')).toBe(true);
    expect(lifecycle.canTransition('awaiting_qr', 'connected')).toBe(true);
    expect(lifecycle.canTransition('connected', 'reconnecting')).toBe(true);
    expect(lifecycle.canTransition('logged_out', 'connected')).toBe(false);

    expect(() => lifecycle.assertTransition('s1', 'created', 'connected')).toThrow(
      InvalidStateTransitionError,
    );
  });

  it('prevents concurrent locks for the same session', () => {
    const lifecycle = new ConnectionLifecycleManager(logger);
    expect(lifecycle.tryAcquireLock('s1')).toBe(true);
    expect(lifecycle.tryAcquireLock('s1')).toBe(false);
    expect(lifecycle.tryAcquireLock('s2')).toBe(true);
    lifecycle.releaseLock('s1');
    expect(lifecycle.tryAcquireLock('s1')).toBe(true);
    lifecycle.dispose();
  });

  it('computes bounded exponential backoff and respects maxAttempts', () => {
    const lifecycle = new ConnectionLifecycleManager(logger, {
      baseDelayMs: 100,
      maxDelayMs: 500,
      maxAttempts: 2,
    });

    expect(lifecycle.computeBackoffMs(0)).toBeGreaterThanOrEqual(100);
    expect(lifecycle.computeBackoffMs(5)).toBeLessThanOrEqual(600);

    expect(lifecycle.scheduleReconnect('s1', () => {})).toBe(true);
    expect(lifecycle.scheduleReconnect('s1', () => {})).toBe(true);
    expect(lifecycle.scheduleReconnect('s1', () => {})).toBe(false);
    lifecycle.dispose();
  });
});
