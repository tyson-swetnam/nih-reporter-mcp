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
   */
  constructor({ enabled = true, ttlMs = 3_600_000, maxEntries = 500 } = {}) {
    // lru-cache requires integer options; environment values may not be.
    ttlMs = Math.round(Number(ttlMs));
    maxEntries = Math.floor(Number(maxEntries));
    this.enabled = Boolean(enabled) && ttlMs > 0 && maxEntries > 0;
    this.stats = { hits: 0, misses: 0, sets: 0 };
    this.lru = this.enabled ? new LRUCache({ max: maxEntries, ttl: ttlMs }) : null;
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
   * Return a cached value or compute, cache and return it.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} compute
   * @returns {Promise<T>}
   */
  async wrap(key, compute) {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const value = await compute();
    this.set(key, value);
    return value;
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
