/**
 * Shared infrastructure for the LIVE integration suite (NIH_LIVE=1).
 *
 * These tests hit the real NIH RePORTER, PubMed E-utilities and iCite APIs.
 * NIH asks for <= 1 request/second per IP, so every live test file uses the
 * single ReporterClient created here (cache disabled, 1 request/second, burst
 * 1). Vitest runs live files serially (fileParallelism: false) but isolates
 * each file in its own module graph, so this module is instantiated once per
 * file; the bucket's initial token is consumed at load time so the first NIH
 * request of a file also waits >= 1 s after the previous file finished.
 *
 * Every outgoing request goes through `countingFetch`, so tests can assert
 * that client-side validation made no request and the suite can report its
 * total NIH request count.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../../src/config.js';
import { createClients, createServer } from '../../src/server.js';
import { ReporterClient } from '../../src/api/reporter-client.js';
import { ResponseCache } from '../../src/utils/cache.js';
import { TokenBucket } from '../../src/utils/rate-limiter.js';

/** Known, stable records used throughout the suite (verified live 2026-12). */
export const KNOWN = Object.freeze({
  applId: 10771306, // 5R33MH125126-04, FY2024
  projectNum: '5R33MH125126-04',
  coreProjectNum: 'R33MH125126',
  piProfileId: 10603393, // Christopher C Abbott
  orgExact: 'UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR',
  awardAmount: 688629,
  opportunity: 'RFA-MH-18-702',
  // P42ES027725 FY2024: parent award 10767853 = 1,724,714 = sum of 9 subprojects.
  p42: 'P42ES027725',
  p42ParentApplId2024: 10767853,
  p42ParentAmount2024: 1_724_714,
  p42Subprojects2024: 9,
  p42ContactPiProfileId: 1867515, // PI of the parent award AND of 2 FY2024 subprojects
  pubCore: 'R01GM123456',
  pubCoreLinks: 17,
});

/** Base filter used by many criterion tests: small (~300 records) and stable. */
export const NM_2024 = Object.freeze({ org_states: ['NM'], fiscal_years: [2024] });

export const requestCounts = { reporter: 0, pubmed: 0, icite: 0, other: 0 };

function hostKind(url) {
  const host = new URL(String(url)).host;
  if (host === 'api.reporter.nih.gov') return 'reporter';
  if (host === 'eutils.ncbi.nlm.nih.gov') return 'pubmed';
  if (host === 'icite.od.nih.gov') return 'icite';
  return 'other';
}

/** Real fetch that counts requests per service. */
export const countingFetch = (url, init) => {
  requestCounts[hostKind(url)] += 1;
  return globalThis.fetch(url, init);
};

/** The one rate limiter for NIH RePORTER in this file's module graph. */
export const reporterRateLimiter = new TokenBucket(1, 1);
// Consume the initial token: the first request of this file waits a full
// second, so the 1 req/s budget also holds across test-file boundaries.
await reporterRateLimiter.acquire();

export const reporter = new ReporterClient({
  requestsPerSecond: 1,
  burstCapacity: 1,
  timeoutMs: 90_000,
  maxRetries: 2,
  cache: new ResponseCache({ enabled: false }),
  rateLimiter: reporterRateLimiter,
  fetch: countingFetch,
});

export const config = loadConfig({
  // Keep an operator's NCBI key if present (raises PubMed limits); nothing else from env.
  ...(process.env.NCBI_API_KEY ? { NCBI_API_KEY: process.env.NCBI_API_KEY } : {}),
  CACHE_ENABLED: 'false',
});

/** PubMed / iCite clients get their own (polite) limiters; RePORTER is the shared one above. */
export const clients = createClients(config, {
  reporter,
  cache: new ResponseCache({ enabled: false }),
  fetch: countingFetch,
});

let client;
let server;

/** Connect an in-memory MCP client to a fresh server built on the shared clients. */
export async function connect() {
  if (client) return client;
  server = createServer(config, clients);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'nih-reporter-live-tests', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  // listTools makes the client cache every outputSchema, so each callTool
  // result's structuredContent is validated client-side as well.
  await client.listTools();
  return client;
}

export async function disconnect() {
  await client?.close();
  await server?.close();
  client = undefined;
  server = undefined;
}

/**
 * Register beforeAll/afterAll for a live test file: connect the MCP client
 * and log the number of requests the file made.
 */
export function useLiveSuite(label) {
  const start = { ...requestCounts };
  const t0 = Date.now();
  beforeAll(connect);
  afterAll(async () => {
    await disconnect();
    const used = Object.fromEntries(Object.entries(requestCounts).map(([k, v]) => [k, v - start[k]]));
    console.log(`[live] ${label}: ${JSON.stringify(used)} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  });
}

/** Call a tool and return the raw CallToolResult. */
export async function callToolRaw(name, args) {
  const c = await connect();
  return c.callTool({ name, arguments: args }, undefined, { timeout: 175_000 });
}

/** Call a tool, assert it succeeded, and return its structuredContent. */
export async function callTool(name, args) {
  const result = await callToolRaw(name, args);
  const text = result.content?.map((c) => c.text).join('\n');
  expect(result.isError, `${name} failed: ${text}`).toBeFalsy();
  expect(result.structuredContent).toBeDefined();
  return result.structuredContent;
}

/** Call a tool that must fail; return the parsed {code, message, ...} error payload (or {message} for SDK errors). */
export async function callToolError(name, args) {
  const result = await callToolRaw(name, args);
  expect(result.isError, `${name} unexpectedly succeeded`).toBe(true);
  const text = result.content?.map((c) => c.text).join('\n') ?? '';
  try {
    return JSON.parse(text).error;
  } catch {
    return { code: undefined, message: text };
  }
}

/** search_awards shortcut. */
export function searchAwards(criteria, { limit = 50, offset = 0, detail, sort } = {}) {
  return callTool('search_awards', {
    criteria,
    pagination: { offset, limit },
    ...(detail ? { detail } : {}),
    ...(sort ? { sort } : {}),
  });
}

/** Assert that a filtered search is a strict, non-empty subset-sized query compared to its baseline. */
export function expectNarrower(filtered, baseline) {
  expect(filtered.meta.total, 'filter should match something').toBeGreaterThan(0);
  expect(filtered.meta.total, 'filter should narrow the baseline').toBeLessThan(baseline.meta.total);
  expect(filtered.results.length).toBe(Math.min(filtered.meta.total, filtered.meta.limit));
}

export const upper = (s) => String(s ?? '').toUpperCase();
