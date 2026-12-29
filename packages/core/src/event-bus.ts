import type { Logger, ProviderEvent } from '@featherwa/shared';

export type EventSubscriber = (event: ProviderEvent) => void | Promise<void>;

/**
 * Lightweight, error-isolated internal event bus.
 */
export class EventBus {
  private readonly subscribers = new Map<string, Set<EventSubscriber>>();
  private readonly logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger.child({ component: 'EventBus' });
  }

  public subscribe(eventType: ProviderEvent['type'] | '*', handler: EventSubscriber): () => void {
    let set = this.subscribers.get(eventType);
    if (set === undefined) {
      set = new Set();
      this.subscribers.set(eventType, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) {
        this.subscribers.delete(eventType);
      }
    };
  }

  public emit(event: ProviderEvent): void {
    const specific = this.subscribers.get(event.type);
    const wildcard = this.subscribers.get('*');

    if (specific !== undefined) {
      for (const handler of specific) {
        this.invokeSafe(handler, event);
      }
    }
    if (wildcard !== undefined) {
      for (const handler of wildcard) {
        this.invokeSafe(handler, event);
      }
    }
  }

  public clear(): void {
    this.subscribers.clear();
  }

  private invokeSafe(handler: EventSubscriber, event: ProviderEvent): void {
    try {
      const result = handler(event);
      if (result instanceof Promise) {
        result.catch((err: unknown) => {
          this.logger.warn({ err, eventType: event.type }, 'Async event subscriber failed');
        });
      }
    } catch (err) {
      this.logger.warn({ err, eventType: event.type }, 'Sync event subscriber failed');
    }
  }
}
