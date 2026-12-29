import type { Logger } from '@featherwa/shared';
import type { StorageAdapter } from '@featherwa/storage';

export const DEFAULT_STORAGE_MAINTENANCE_INTERVAL_MS = 3_600_000;

export interface StorageMaintenanceOptions {
  storage: Pick<
    StorageAdapter,
    'pruneIdempotencyRecords' | 'pruneRetryMessages' | 'pruneWebhookDeliveries'
  >;
  retentionDays: number;
  logger: Pick<Logger, 'info' | 'error'>;
  intervalMs?: number;
}

export interface StorageMaintenanceHandle {
  runOnce: () => void;
  stop: () => void;
}

export function startStorageMaintenance(
  options: StorageMaintenanceOptions,
): StorageMaintenanceHandle {
  const intervalMs = options.intervalMs ?? DEFAULT_STORAGE_MAINTENANCE_INTERVAL_MS;

  const runOnce = (): void => {
    try {
      const prunedIdempotency = options.storage.pruneIdempotencyRecords();
      const prunedRetryMessages = options.storage.pruneRetryMessages();
      const retentionCutoff = Date.now() - options.retentionDays * 86_400_000;
      const prunedWebhookDeliveries = options.storage.pruneWebhookDeliveries(retentionCutoff);

      if (prunedIdempotency > 0 || prunedRetryMessages > 0 || prunedWebhookDeliveries > 0) {
        options.logger.info(
          {
            prunedIdempotency,
            prunedRetryMessages,
            prunedWebhookDeliveries,
          },
          'Pruned expired storage records',
        );
      }
    } catch (error) {
      options.logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'Storage maintenance failed',
      );
    }
  };

  runOnce();

  const timer = setInterval(runOnce, intervalMs);
  timer.unref();

  return {
    runOnce,
    stop: () => {
      clearInterval(timer);
    },
  };
}
