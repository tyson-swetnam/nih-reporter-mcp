import { describe, it, expect, vi, afterEach } from 'vitest';
import { ResponseCache, stableStringify } from '../../src/utils/cache.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ResponseCache get/set', () => {
  it('returns undefined and counts a miss for unknown keys', () => {
    const cache = new ResponseCache();
    expect(cache.get('nope')).toBeUndefined();
    expect(cache.getStats()).toMatchObject({ hits: 0, misses: 1, sets: 0, size: 0 });
  });

  it('stores and returns values, counting hits and sets', () => {
    const cache = new ResponseCache();
    cache.set('k', { a: 1, list: [1, 2] });
    expect(cache.get('k')).toEqual({ a: 1, list: [1, 2] });
    expect(cache.getStats()).toMatchObject({ enabled: true, hits: 1, misses: 0, sets: 1, size: 1 });
  });

  it('treats a cached null as a hit', () => {
    const cache = new ResponseCache();
    cache.set('k', null);
    expect(cache.get('k')).toBeNull();
    expect(cache.getStats()).toMatchObject({ hits: 1, misses: 0 });
  });

  it('evicts least-recently-used entries beyond maxEntries', () => {
    const cache = new ResponseCache({ maxEntries: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // a becomes most recently used
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.getStats().size).toBe(2);
  });
});

describe('ResponseCache structuredClone isolation', () => {
  it('mutating the value passed to set does not change the cache', () => {
    const cache = new ResponseCache();
    const value = { nested: { n: 1 }, arr: [1] };
    cache.set('k', value);
    value.nested.n = 99;
    value.arr.push(2);
    expect(cache.get('k')).toEqual({ nested: { n: 1 }, arr: [1] });
  });

  it('mutating a value returned by get does not change the cache', () => {
    const cache = new ResponseCache();
    cache.set('k', { nested: { n: 1 }, arr: [1] });
    const first = cache.get('k');
    first.nested.n = 42;
    first.arr.length = 0;
    first.added = true;
    expect(cache.get('k')).toEqual({ nested: { n: 1 }, arr: [1] });
    expect(cache.get('k')).not.toBe(cache.get('k'));
  });

  it('mutating the value returned by a wrap miss does not change the cache', async () => {
    const cache = new ResponseCache();
    const fresh = await cache.wrap('k', async () => ({ results: [{ id: 1 }] }));
    fresh.results[0].id = 999;
    fresh.results.push({ id: 2 });
    expect(await cache.wrap('k', async () => 'never')).toEqual({ results: [{ id: 1 }] });
  });

  it('mutating the value returned by a wrap hit does not change the cache', async () => {
    const cache = new ResponseCache();
    await cache.wrap('k', async () => ({ results: [{ id: 1 }] }));
    const hit = await cache.wrap('k', async () => 'never');
    hit.results[0].id = 7;
    expect(cache.get('k')).toEqual({ results: [{ id: 1 }] });
  });
});

describe('ResponseCache.wrap', () => {
  it('computes once and serves later calls from the cache', async () => {
    const cache = new ResponseCache();
    const compute = vi.fn(async () => ({ value: 1 }));
    expect(await cache.wrap('k', compute)).toEqual({ value: 1 });
    expect(await cache.wrap('k', compute)).toEqual({ value: 1 });
    expect(compute).toHaveBeenCalledTimes(1);
    expect(cache.getStats()).toMatchObject({ hits: 1, misses: 1, sets: 1, hitRate: 0.5 });
  });

  it('does not cache rejected computations', async () => {
    const cache = new ResponseCache();
    const compute = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('ok');
    await expect(cache.wrap('k', compute)).rejects.toThrow('boom');
    expect(await cache.wrap('k', compute)).toBe('ok');
    expect(compute).toHaveBeenCalledTimes(2);
    expect(cache.getStats().sets).toBe(1);
  });

  it('uses separate entries for different keys', async () => {
    const cache = new ResponseCache();
    await cache.wrap('a', async () => 'A');
    await cache.wrap('b', async () => 'B');
    expect(cache.get('a')).toBe('A');
    expect(cache.get('b')).toBe('B');
  });
});

describe('ResponseCache TTL', () => {
  it('expires entries after ttlMs', async () => {
    // lru-cache captured the global `performance` object at import time and
    // memoises "now" for ttlResolution (1 ms) via setTimeout. Drive both.
    let now = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const cache = new ResponseCache({ ttlMs: 1_000 });
    cache.set('k', 'v');

    now += 999;
    await vi.advanceTimersByTimeAsync(5);
    expect(cache.get('k')).toBe('v');

    now += 2;
    await vi.advanceTimersByTimeAsync(5);
    expect(cache.get('k')).toBeUndefined();
    expect(cache.getStats()).toMatchObject({ hits: 1, misses: 1 });
  });

  it('wrap recomputes after expiry', async () => {
    let now = 5_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const cache = new ResponseCache({ ttlMs: 100 });
    const compute = vi.fn(async () => compute.mock.calls.length);
    expect(await cache.wrap('k', compute)).toBe(1);
    expect(await cache.wrap('k', compute)).toBe(1);

    now += 500;
    await vi.advanceTimersByTimeAsync(5);
    expect(await cache.wrap('k', compute)).toBe(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });
});

describe('ResponseCache disabled mode', () => {
  it.each([
    ['enabled: false', { enabled: false }],
    ['ttlMs: 0', { ttlMs: 0 }],
    ['maxEntries: 0', { maxEntries: 0 }],
  ])('%s never stores, never counts lookups, and wrap always computes', async (_label, options) => {
    const cache = new ResponseCache(options);
    expect(cache.enabled).toBe(false);
    cache.set('k', 1);
    expect(cache.get('k')).toBeUndefined();

    const compute = vi.fn(async () => 'fresh');
    expect(await cache.wrap('k', compute)).toBe('fresh');
    expect(await cache.wrap('k', compute)).toBe('fresh');
    expect(compute).toHaveBeenCalledTimes(2);

    expect(cache.getStats()).toEqual({ enabled: false, hits: 0, misses: 0, sets: 0, size: 0, hitRate: 0 });
    expect(() => cache.clear()).not.toThrow();
  });
});

describe('ResponseCache stats', () => {
  it('hitRate is 0 with no lookups and hits/(hits+misses) afterwards', () => {
    const cache = new ResponseCache();
    expect(cache.getStats().hitRate).toBe(0);
    cache.set('k', 1);
    cache.get('k');
    cache.get('k');
    cache.get('k');
    cache.get('missing');
    expect(cache.getStats()).toMatchObject({ hits: 3, misses: 1, hitRate: 0.75 });
  });

  it('clear() empties the cache and resets stats', () => {
    const cache = new ResponseCache();
    cache.set('k', 1);
    cache.get('k');
    cache.clear();
    expect(cache.getStats()).toEqual({ enabled: true, hits: 0, misses: 0, sets: 0, size: 0, hitRate: 0 });
    expect(cache.get('k')).toBeUndefined();
  });

  // BUG: lru-cache requires integer ttl/max; loadConfig passes any finite
  // number (e.g. CACHE_TTL=1500.5), so server start-up throws a TypeError.
  it('tolerates non-integer ttlMs / maxEntries from the environment', () => {
    expect(() => new ResponseCache({ ttlMs: 1500.5, maxEntries: 10.5 })).not.toThrow();
  });
});

describe('ResponseCache.key / stableStringify', () => {
  it('is independent of object key order at every depth', () => {
    const a = { criteria: { fiscal_years: [2024], org_names: ['X'] }, limit: 10, offset: 0 };
    const b = { offset: 0, limit: 10, criteria: { org_names: ['X'], fiscal_years: [2024] } };
    expect(stableStringify(a)).toBe(stableStringify(b));
    expect(ResponseCache.key('projects', a)).toBe(ResponseCache.key('projects', b));
  });

  it('preserves array order (arrays are ordered data)', () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
  });

  it('drops undefined-valued properties, like JSON.stringify', () => {
    expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('distinguishes null from a missing property', () => {
    expect(stableStringify({ a: null })).not.toBe(stableStringify({}));
  });

  it('matches JSON.stringify for primitives and sorted plain objects', () => {
    for (const v of [null, 1, 'x', true, [1, 'a', null], { b: 2, a: [{ d: 1, c: 2 }] }]) {
      expect(JSON.parse(stableStringify(v))).toEqual(v);
    }
    expect(stableStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(stableStringify('he"llo')).toBe(JSON.stringify('he"llo'));
  });

  it('namespaces keys', () => {
    expect(ResponseCache.key('projects', { a: 1 })).toBe('projects:{"a":1}');
    expect(ResponseCache.key('projects', { a: 1 })).not.toBe(ResponseCache.key('publications', { a: 1 }));
  });
});

describe('ResponseCache single-flight', () => {
  it('concurrent identical wraps share one computation and get independent copies', async () => {
    const cache = new ResponseCache();
    let resolve;
    const compute = vi.fn(() => new Promise((r) => (resolve = r)));
    const calls = [cache.wrap('k', compute), cache.wrap('k', compute), cache.wrap('k', compute)];
    expect(compute).toHaveBeenCalledTimes(1);
    resolve({ n: 1 });
    const [a, b, c] = await Promise.all(calls);
    expect(a).toEqual({ n: 1 });
    a.n = 99;
    expect(b).toEqual({ n: 1 });
    expect(c).toEqual({ n: 1 });
    expect(cache.inflight.size).toBe(0);
  });

  it('a shared failure rejects every waiter and is not cached', async () => {
    const cache = new ResponseCache();
    const compute = vi.fn(async () => {
      throw new Error('boom');
    });
    const results = await Promise.allSettled([cache.wrap('k', compute), cache.wrap('k', compute)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(cache.inflight.size).toBe(0);
    await expect(cache.wrap('k', async () => 'ok')).resolves.toBe('ok');
  });
});

describe('ResponseCache maxBytes', () => {
  it('evicts by approximate JSON size when maxBytes is set', () => {
    const cache = new ResponseCache({ maxEntries: 100, maxBytes: 250 });
    cache.set('a', 'x'.repeat(100));
    cache.set('b', 'y'.repeat(100));
    cache.set('c', 'z'.repeat(100));
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')).toBe('z'.repeat(100));
  });
});

describe('ResponseCache single-flight with per-caller cancellation', () => {
  /** A compute that settles only when told to, or rejects when its own signal aborts. */
  function controllable(signal) {
    let resolve;
    const promise = new Promise((res, rej) => {
      resolve = res;
      signal?.addEventListener('abort', () => rej(new Error('compute aborted')), { once: true });
    });
    return { promise, resolve };
  }

  it('the owner cancelling does not fail a live joiner: the joiner re-runs with its own compute', async () => {
    const cache = new ResponseCache();
    const a = new AbortController();
    const b = new AbortController();
    const computeA = controllable(a.signal);
    const computeB = controllable(b.signal);
    const cancelled = () => new Error('cancelled');
    const pa = cache.wrap('k', () => computeA.promise, { signal: a.signal, cancelledError: cancelled });
    const fb = vi.fn(() => computeB.promise);
    const pb = cache.wrap('k', fb, { signal: b.signal, cancelledError: cancelled });
    expect(fb).not.toHaveBeenCalled(); // joined A's computation
    a.abort();
    await expect(pa).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(fb).toHaveBeenCalledTimes(1));
    computeB.resolve({ ok: true });
    await expect(pb).resolves.toEqual({ ok: true });
    expect(cache.get('k')).toEqual({ ok: true });
  });

  it('a joiner can cancel while waiting on someone else’s computation; the owner is unaffected', async () => {
    const cache = new ResponseCache();
    const a = new AbortController();
    const b = new AbortController();
    const computeA = controllable(a.signal);
    const pa = cache.wrap('k', () => computeA.promise, { signal: a.signal });
    const pb = cache.wrap('k', async () => 'unused', { signal: b.signal, cancelledError: () => new Error('b cancelled') });
    b.abort();
    await expect(pb).rejects.toThrow('b cancelled');
    computeA.resolve('value');
    await expect(pa).resolves.toBe('value');
  });

  it('a real (non-cancellation) failure is shared, not retried', async () => {
    const cache = new ResponseCache();
    const b = new AbortController();
    let fail;
    const compute = vi.fn(() => new Promise((_r, rej) => (fail = rej)));
    const pa = cache.wrap('k', compute, { signal: new AbortController().signal });
    const pb = cache.wrap('k', compute, { signal: b.signal });
    fail(new Error('HTTP 500'));
    await expect(pa).rejects.toThrow('HTTP 500');
    await expect(pb).rejects.toThrow('HTTP 500');
    expect(compute).toHaveBeenCalledTimes(1);
  });
});
