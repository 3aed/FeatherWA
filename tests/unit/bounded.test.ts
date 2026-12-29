import { describe, expect, it } from 'vitest';
import { BoundedLruCache, BoundedQueue } from '@featherwa/shared';

describe('BoundedQueue', () => {
  it('drops oldest items when dropPolicy is drop-oldest', () => {
    const q = new BoundedQueue<number>(2, 'drop-oldest');
    expect(q.push(1)).toBe(true);
    expect(q.push(2)).toBe(true);
    expect(q.push(3)).toBe(true);
    expect(q.size).toBe(2);
    expect(q.shift()).toBe(2);
    expect(q.shift()).toBe(3);
  });

  it('rejects new items when dropPolicy is reject', () => {
    const q = new BoundedQueue<number>(2, 'reject');
    expect(q.push(1)).toBe(true);
    expect(q.push(2)).toBe(true);
    expect(q.push(3)).toBe(false);
    expect(q.size).toBe(2);
  });
});

describe('BoundedLruCache', () => {
  it('evicts least-recently-used entry when capacity is reached', () => {
    const cache = new BoundedLruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    // Access 'a' so 'b' becomes LRU
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });
});
