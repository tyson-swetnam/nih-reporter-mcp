/**
 * Small LRU + TTL response cache.
 */
import { LRUCache } from 'lru-cache';

export class ResponseCache {
  /**
   * @param {object} [options]
   * @param {boolean} [options.enabled=true]
   * @param {number} [options.ttlMs=3600000]
   * @param {number} [options.maxEntries=500]
   * @param {number} [options.maxBytes] - Approximate memory cap (JSON size of stored values)
   */
  constructor({ enabled = true, ttlMs = 3_600_000, maxEntries = 500, maxBytes } = {}) {
    // lru-cache requires integer options; environment values may not be.
    ttlMs = Math.round(Number(ttlMs));
    maxEntries = Math.floor(Number(maxEntries));
    const bytes = Math.floor(Number(maxBytes));
    this.enabled = Boolean(enabled) && ttlMs > 0 && maxEntries > 0;
    this.stats = { hits: 0, misses: 0, sets: 0 };
    this.inflight = new Map();
    this.lru = this.enabled
      ? new LRUCache({
          max: maxEntries,
          ttl: ttlMs,
          ...(bytes > 0 ? { maxSize: bytes, sizeCalculation: (value) => Math.max(1, JSON.stringify(value)?.length ?? 1) } : {}),
        })
      : null;
  }

  /**
   * Deterministic cache key: object keys are sorted so logically identical
   * requests share an entry regardless of property order.
   */
  static key(namespace, value) {
    return `${namespace}:${stableStringify(value)}`;
  }

  get(key) {
    if (!this.enabled) return undefined;
    const value = this.lru.get(key);
    if (value === undefined) {
      this.stats.misses += 1;
      return undefined;
    }
    this.stats.hits += 1;
    return structuredClone(value);
  }

  set(key, value) {
    if (!this.enabled) return;
    this.stats.sets += 1;
    this.lru.set(key, structuredClone(value));
  }

  /**
   * Return a cached value or compute, cache and return it. Concurrent callers
   * for the same key share one in-flight computation (single-flight), so
   * identical simultaneous requests cost one upstream call. Failures are
   * never cached.
   *
   * Cancellation is per caller: each caller waits under its own `signal`
   * (aborting it rejects only that caller, with `cancelledError()`), and if
   * the shared computation failed only because the caller that started it
   * cancelled, a caller that is still live re-runs `compute` itself.
   * `compute` must therefore use the signal of the caller that passed it.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} compute
   * @param {object} [options]
   * @param {AbortSignal} [options.signal]
   * @param {() => Error} [options.cancelledError]
   * @returns {Promise<T>}
   */
  async wrap(key, compute, { signal, cancelledError = () => signal.reason } = {}) {
    if (!this.enabled) return compute();
    for (;;) {
      if (signal?.aborted) throw cancelledError();
      const cached = this.get(key);
      if (cached !== undefined) return cached;
      let entry = this.inflight.get(key);
      if (!entry) {
        entry = { signal, promise: null };
        entry.promise = (async () => {
          try {
            const value = await compute();
            this.set(key, value);
            return value;
          } finally {
            if (this.inflight.get(key) === entry) this.inflight.delete(key);
          }
        })();
        this.inflight.set(key, entry);
      }
      try {
        return structuredClone(await waitUnlessAborted(entry.promise, signal));
      } catch (error) {
        if (signal?.aborted) throw cancelledError();
        // The owner cancelled; this caller did not: retry with our own compute.
        if (entry.signal?.aborted && entry.signal !== signal) continue;
        throw error;
      }
    }
  }

  clear() {
    this.lru?.clear();
    this.stats = { hits: 0, misses: 0, sets: 0 };
  }

  getStats() {
    const lookups = this.stats.hits + this.stats.misses;
    return {
      enabled: this.enabled,
      ...this.stats,
      size: this.lru?.size ?? 0,
      hitRate: lookups ? this.stats.hits / lookups : 0,
    };
  }
}

/** JSON.stringify with sorted object keys (same value semantics as JSON). */
export function stableStringify(value) {
  if (value && typeof value.toJSON === 'function') return stableStringify(value.toJSON());
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined || typeof v === 'function' || typeof v === 'symbol' ? 'null' : stableStringify(v))).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol')
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Await `promise`, but reject as soon as `signal` aborts. */
function waitUnlessAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
