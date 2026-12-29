/**
 * Fixed-capacity FIFO queue that drops the oldest item when full
 * or rejects when configured with dropPolicy = 'reject'.
 */
export class BoundedQueue<T> {
  private readonly items: T[] = [];
  private readonly capacity: number;
  private readonly dropPolicy: 'drop-oldest' | 'reject';
  private _droppedCount = 0;

  constructor(capacity: number, dropPolicy: 'drop-oldest' | 'reject' = 'drop-oldest') {
    if (capacity <= 0 || !Number.isInteger(capacity)) {
      throw new RangeError('BoundedQueue capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.dropPolicy = dropPolicy;
  }

  public get size(): number {
    return this.items.length;
  }

  public get maxCapacity(): number {
    return this.capacity;
  }

  public get droppedCount(): number {
    return this._droppedCount;
  }

  public push(item: T): boolean {
    if (this.items.length >= this.capacity) {
      if (this.dropPolicy === 'reject') {
        this._droppedCount += 1;
        return false;
      }
      this.items.shift();
      this._droppedCount += 1;
    }
    this.items.push(item);
    return true;
  }

  public shift(): T | undefined {
    return this.items.shift();
  }

  public clear(): void {
    this.items.length = 0;
  }
}

interface CacheEntry<V> {
  readonly value: V;
  readonly expiresAt: number | undefined;
}

/**
 * Bounded LRU cache with optional per-entry TTL.
 */
export class BoundedLruCache<K, V> {
  private readonly map = new Map<K, CacheEntry<V>>();
  private readonly capacity: number;
  private readonly defaultTtlMs: number | undefined;

  constructor(capacity: number, defaultTtlMs?: number) {
    if (capacity <= 0 || !Number.isInteger(capacity)) {
      throw new RangeError('BoundedLruCache capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.defaultTtlMs = defaultTtlMs;
  }

  public get size(): number {
    return this.map.size;
  }

  public get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt !== undefined && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  public set(key: K, value: V, ttlMs = this.defaultTtlMs): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    const expiresAt = ttlMs !== undefined ? Date.now() + ttlMs : undefined;
    this.map.set(key, { value, expiresAt });
  }

  public delete(key: K): boolean {
    return this.map.delete(key);
  }

  public clear(): void {
    this.map.clear();
  }
}
