import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { ResourceSnapshot } from '@featherwa/shared';

export interface SessionCountProvider {
  getCounts(): { activeSessions: number; connectedSessions: number };
}

export interface OperationalMetricsProvider {
  getMetrics(): {
    totalReconnects: number;
    webhookPending: number;
    webhookDropped: number;
  };
}

export interface ExtendedResourceSnapshot extends ResourceSnapshot {
  readonly totalReconnects: number;
  readonly webhookPending: number;
  readonly webhookDropped: number;
}

/**
 * Lightweight runtime resource monitor for RSS, heap, CPU, event loop lag,
 * and operational queue/reconnect pressure.
 */
export class ResourceMonitor {
  private readonly sessionCounts: SessionCountProvider;
  private readonly operationalMetrics: OperationalMetricsProvider | undefined;
  private histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private lastCpuUsage = process.cpuUsage();

  constructor(
    sessionCounts: SessionCountProvider,
    operationalMetrics?: OperationalMetricsProvider,
  ) {
    this.sessionCounts = sessionCounts;
    this.operationalMetrics = operationalMetrics;
  }

  public start(): void {
    if (this.histogram !== null) {
      return;
    }
    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.histogram.enable();
    this.lastCpuUsage = process.cpuUsage();
  }

  public stop(): void {
    if (this.histogram !== null) {
      this.histogram.disable();
      this.histogram = null;
    }
  }

  public snapshot(): ExtendedResourceSnapshot {
    const mem = process.memoryUsage();
    const cpuDelta = process.cpuUsage(this.lastCpuUsage);
    this.lastCpuUsage = process.cpuUsage();

    const lagNs = this.histogram !== null ? this.histogram.mean : 0;
    const eventLoopLagMs = Number.isFinite(lagNs) ? Math.round((lagNs / 1e6) * 100) / 100 : 0;
    if (this.histogram !== null) {
      this.histogram.reset();
    }

    const { activeSessions, connectedSessions } = this.sessionCounts.getCounts();
    const op = this.operationalMetrics?.getMetrics() ?? {
      totalReconnects: 0,
      webhookPending: 0,
      webhookDropped: 0,
    };

    return {
      timestamp: Date.now(),
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      cpuUserMicros: cpuDelta.user,
      cpuSystemMicros: cpuDelta.system,
      eventLoopLagMs,
      activeSessions,
      connectedSessions,
      totalReconnects: op.totalReconnects,
      webhookPending: op.webhookPending,
      webhookDropped: op.webhookDropped,
    };
  }
}
