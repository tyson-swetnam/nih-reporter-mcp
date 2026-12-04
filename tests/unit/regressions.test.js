/**
 * Regression tests for bugs found while building the v2 test suite.
 */
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { stableStringify, ResponseCache } from '../../src/utils/cache.js';
import { buildProjectCriteria, projectCriteriaSchema, toNameCriteria } from '../../src/schemas/criteria.js';
import { getPublicationsInput } from '../../src/tools/get-publications.js';

describe('config: invalid numeric environment values fall back safely', () => {
  it.each([
    ['RATE_LIMIT_REQUESTS_PER_SECOND', '0', (c) => c.reporter.requestsPerSecond, 1],
    ['RATE_LIMIT_REQUESTS_PER_SECOND', '-2', (c) => c.reporter.requestsPerSecond, 1],
    ['RATE_LIMIT_REQUESTS_PER_SECOND', '0.5', (c) => c.reporter.requestsPerSecond, 0.5],
    ['RATE_LIMIT_BURST_CAPACITY', '0', (c) => c.reporter.burstCapacity, 1],
    ['RATE_LIMIT_BURST_CAPACITY', '2.6', (c) => c.reporter.burstCapacity, 3],
    ['NIH_API_TIMEOUT', '-1', (c) => c.reporter.timeoutMs, 60_000],
    ['NIH_API_MAX_RETRIES', '-3', (c) => c.reporter.maxRetries, 0],
    ['NIH_API_MAX_RETRIES', '1.4', (c) => c.reporter.maxRetries, 1],
    ['CACHE_TTL', '1500.5', (c) => c.cache.ttlMs, 1501],
    ['CACHE_MAX_SIZE', '10.9', (c) => c.cache.maxEntries, 10],
    ['MCP_HTTP_PORT', '0', (c) => c.http.port, 3000],
  ])('%s=%s', (key, value, pick, expected) => {
    expect(pick(loadConfig({ [key]: value }))).toBe(expected);
  });

  it('a config with zero rates still builds working clients', async () => {
    const { createClients } = await import('../../src/server.js');
    expect(() => createClients(loadConfig({ RATE_LIMIT_REQUESTS_PER_SECOND: '0', RATE_LIMIT_BURST_CAPACITY: '0', CACHE_TTL: '0.4' }))).not.toThrow();
  });

  it('CACHE_TTL=0 disables the cache instead of throwing', () => {
    const c = loadConfig({ CACHE_TTL: '0' });
    expect(new ResponseCache(c.cache).enabled).toBe(false);
  });
});

describe('stableStringify matches JSON value semantics', () => {
  it.each([
    [[undefined], [null]],
    [{ a: [undefined, 1] }, { a: [null, 1] }],
    [{ a: undefined, b: 1 }, { b: 1 }],
    [{ d: new Date('2024-01-02T00:00:00Z') }, { d: '2024-01-02T00:00:00.000Z' }],
  ])('%j', (value, jsonEquivalent) => {
    expect(stableStringify(value)).toBe(JSON.stringify(jsonEquivalent));
  });

  it('different arrays never share a key', () => {
    expect(stableStringify({ a: [undefined] })).not.toBe(stableStringify({ a: [] }));
  });
});

describe('person names never reach RePORTER in a form that matches nothing', () => {
  it.each([
    [{ any_name: 'Smith, John A' }, { last_name: 'Smith', first_name: 'John', middle_name: 'A' }],
    [{ any_name: 'Smith, John', first_name: 'Jonathan' }, { last_name: 'Smith', first_name: 'Jonathan' }],
    [{ any_name: '  John   Smith ' }, { any_name: 'John Smith' }],
    [{ last_name: ' Smith ', first_name: '' }, { last_name: 'Smith' }],
    ['Smith,', { last_name: 'Smith' }],
    [', John', { first_name: 'John' }],
  ])('%j', (input, expected) => {
    expect(toNameCriteria(input)).toEqual(expected);
  });

  it('object any_name with a comma is split end-to-end', () => {
    const parsed = projectCriteriaSchema.parse({ po_names: [{ any_name: 'Evans, Jovier' }] });
    expect(buildProjectCriteria(parsed).po_names).toEqual([{ last_name: 'Evans', first_name: 'Jovier' }]);
  });

  it.each([',', ' , ', '--', { any_name: ',' }])('rejects name with no letters or digits: %j', (name) => {
    expect(projectCriteriaSchema.safeParse({ pi_names: [name] }).success).toBe(false);
  });
});

describe('get_publications PMID validation', () => {
  it('accepts numbers and numeric strings', () => {
    expect(getPublicationsInput.parse({ criteria: { pmids: [32995509, ' 22642909 '] } }).criteria.pmids).toEqual([32995509, 22642909]);
  });

  it.each([['PMC7445780'], [-5], [0], [1.5], ['10.1093/x']])('rejects %j with an explanatory message', (value) => {
    const result = getPublicationsInput.safeParse({ criteria: { pmids: [value] } });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error.issues)).toMatch(/PMIDs must be positive integers|too small|integer|Too small/i);
  });
});

describe('production client wiring (createClients with only fetch injected)', () => {
  it('shares one rate limiter per API, enables caches and keeps PMID entries in their own cache', async () => {
    const { createClients: make } = await import('../../src/server.js');
    const { loadConfig: load } = await import('../../src/config.js');
    const clients = make(load({}), { fetch: async () => new Response('{}') });
    expect(clients.cache.enabled).toBe(true);
    expect(clients.pmidCache.enabled).toBe(true);
    expect(clients.reporter.cache).toBe(clients.cache);
    expect(clients.pubmed.cache).toBe(clients.pmidCache);
    expect(clients.icite.cache).toBe(clients.pmidCache);
    expect(clients.pmidCache).not.toBe(clients.cache);
    expect(clients.reporter.rateLimiter.getState()).toMatchObject({ capacity: 1, refillRate: 1 });
  });

  it('applies RATE_LIMIT_* settings to the RePORTER limiter', async () => {
    const { createClients: make } = await import('../../src/server.js');
    const { loadConfig: load } = await import('../../src/config.js');
    const clients = make(load({ RATE_LIMIT_REQUESTS_PER_SECOND: '0.5', RATE_LIMIT_BURST_CAPACITY: '3' }), { fetch: async () => new Response('{}') });
    expect(clients.reporter.rateLimiter.getState()).toMatchObject({ capacity: 3, refillRate: 0.5 });
  });

  it('PubMed enrichment of many PMIDs does not evict cached RePORTER responses', async () => {
    const { createClients: make } = await import('../../src/server.js');
    const { loadConfig: load } = await import('../../src/config.js');
    const clients = make(load({ CACHE_MAX_SIZE: '5' }), { fetch: async () => new Response('{}') });
    clients.cache.set('reporter:x', { ok: true });
    for (let i = 0; i < 50; i += 1) clients.pmidCache.set(`pubmed:${i}`, { i });
    expect(clients.cache.get('reporter:x')).toEqual({ ok: true });
  });
});

describe('single-flight + cancellation through ReporterClient', () => {
  it('one caller cancelling does not fail another caller making the identical request', async () => {
    const { ReporterClient } = await import('../../src/api/reporter-client.js');
    const { ResponseCache } = await import('../../src/utils/cache.js');
    let calls = 0;
    const fetch = (_url, init) => {
      calls += 1;
      if (calls === 1) {
        return new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason), { once: true }));
      }
      return Promise.resolve(new Response(JSON.stringify({ meta: { total: 1 }, results: [{ appl_id: 1 }] }), { headers: { 'content-type': 'application/json' } }));
    };
    const reporter = new ReporterClient({ cache: new ResponseCache(), fetch, rateLimiter: { acquire: async () => {} }, sleep: async () => {} });
    const body = { criteria: { fiscal_years: [2024] }, offset: 0, limit: 1 };
    const a = new AbortController();
    const b = new AbortController();
    const pa = reporter.searchProjects(body, { signal: a.signal });
    const pb = reporter.searchProjects(body, { signal: b.signal });
    await vi.waitFor(() => expect(calls).toBe(1));
    a.abort();
    await expect(pa).rejects.toMatchObject({ message: expect.stringMatching(/cancelled/) });
    await expect(pb).resolves.toMatchObject({ results: [{ appl_id: 1 }] });
    expect(calls).toBe(2);
  });
});
