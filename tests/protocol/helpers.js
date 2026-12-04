/**
 * Protocol-test harness.
 *
 * - createFakeFetch(): a fetch stand-in that routes by host + path (+ an
 *   optional predicate on the parsed request), records every request and
 *   returns real `Response` objects. Unmatched requests are recorded and
 *   answered with a non-retryable HTTP 599 so they can never masquerade as a
 *   legitimate 4xx (INVALID_PARAMS) or a retryable network error.
 * - createTestServer(): the real McpServer (createServer + createClients)
 *   connected to an SDK Client over InMemoryTransport, with fetch, sleep and
 *   the rate limiter injected and the response cache disabled.
 * - Fixture loaders and synthetic RePORTER record builders.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../../src/config.js';
import { createClients, createServer } from '../../src/server.js';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = join(here, '..', 'fixtures');
export const REPO_ROOT = join(here, '..', '..');

export const HOSTS = Object.freeze({
  reporter: 'api.reporter.nih.gov',
  eutils: 'eutils.ncbi.nlm.nih.gov',
  icite: 'icite.od.nih.gov',
});

export const UNMATCHED_STATUS = 599;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const fixtureText = new Map();

/** Load a JSON fixture from tests/fixtures (a fresh deep copy on every call). */
export function fixture(name) {
  const file = name.endsWith('.json') ? name : `${name}.json`;
  if (!fixtureText.has(file)) fixtureText.set(file, readFileSync(join(FIXTURES_DIR, file), 'utf8'));
  return JSON.parse(fixtureText.get(file));
}

/** A 200 JSON reply whose body is a fixture. */
export function fixtureReply(name) {
  return { json: fixture(name) };
}

// ---------------------------------------------------------------------------
// Fake fetch
// ---------------------------------------------------------------------------

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

function toRecord(input, init = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const parsed = new URL(url);
  const method = (init.method || 'GET').toUpperCase();
  const contentType = headerValue(init.headers, 'content-type') || '';
  const rawBody = init.body === undefined || init.body === null ? undefined : String(init.body);
  let body;
  if (rawBody !== undefined) {
    if (contentType.includes('application/json')) body = JSON.parse(rawBody);
    else if (contentType.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(rawBody));
    else body = rawBody;
  }
  return {
    method,
    url,
    host: parsed.host,
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    headers: { ...(init.headers || {}) },
    contentType,
    body,
    rawBody,
  };
}

function toResponse(reply) {
  if (reply instanceof Response) return reply;
  const { status = 200, json, text, headers = {} } = reply ?? {};
  const bodyText = text !== undefined ? text : json !== undefined ? JSON.stringify(json) : '';
  const hdrs = { ...(json !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}), ...headers };
  // Response bodies are not allowed for 204/304.
  return new Response(status === 204 || status === 304 ? null : bodyText, { status, headers: hdrs });
}

function routeMatches(route, req) {
  if (route.method && route.method.toUpperCase() !== req.method) return false;
  if (route.host && route.host !== req.host) return false;
  if (route.path instanceof RegExp ? !route.path.test(req.path) : route.path && route.path !== req.path) return false;
  if (route.when && !route.when(req)) return false;
  return true;
}

/**
 * @typedef {object} ReplySpec
 * @property {number} [status=200]
 * @property {unknown} [json]
 * @property {string} [text]
 * @property {Record<string,string>} [headers]
 * @property {Error} [throws] - Reject the fetch with this error (network failure)
 *
 * @typedef {object} Route
 * @property {string} [method]
 * @property {string} [host]
 * @property {string|RegExp} [path]
 * @property {(req: object) => boolean} [when]
 * @property {ReplySpec|Response|((req: object, call: number) => ReplySpec|Response|Promise<ReplySpec|Response>)} [reply]
 * @property {Array<ReplySpec>} [replies] - Consumed in order; the last one repeats
 */

/** RePORTER PascalCase include_fields name -> snake_case record key (e.g. ProjectDetailUrl -> project_detail_url). */
export function includeFieldKey(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * Emulate RePORTER's include_fields on a project-search reply: keep only the
 * requested keys in each result (unknown names are silently dropped, like the
 * real API). Without this, a wrong field list would go unnoticed in tests.
 */
function applyIncludeFields(req, reply) {
  const fields = req.body?.include_fields;
  if (req.path !== '/v2/projects/search' || !Array.isArray(fields) || !Array.isArray(reply?.json?.results)) return reply;
  const keys = new Set(fields.map(includeFieldKey));
  const results = reply.json.results.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keys.has(k))));
  return { ...reply, json: { ...reply.json, results } };
}

/**
 * @param {Route[]} [routes] - First matching route wins
 */
export function createFakeFetch(routes = []) {
  const requests = [];
  const unmatched = [];
  const list = [...routes];

  const fetch = async (input, init = {}) => {
    const req = toRecord(input, init);
    requests.push(req);
    const route = list.find((r) => routeMatches(r, req));
    if (!route) {
      unmatched.push(req);
      return toResponse({ status: UNMATCHED_STATUS, json: { message: `No fake route for ${req.method} ${req.url}` } });
    }
    const call = route.calls ?? 0;
    route.calls = call + 1;
    let reply;
    if (route.replies) reply = route.replies[Math.min(call, route.replies.length - 1)];
    else if (typeof route.reply === 'function') reply = await route.reply(req, call);
    else reply = route.reply;
    if (reply?.throws) throw reply.throws;
    return toResponse(applyIncludeFields(req, reply));
  };

  return {
    fetch,
    requests,
    unmatched,
    routes: list,
    /** Add a route at the front (highest priority). */
    use(route) {
      list.unshift(route);
      return route;
    },
    /** Requests to one host/path, e.g. byPath('/v2/projects/search'). */
    byPath(path) {
      return requests.filter((r) => r.path === path);
    },
  };
}

// ---------------------------------------------------------------------------
// Route + reply builders
// ---------------------------------------------------------------------------

export const PROJECTS_PATH = '/v2/projects/search';
export const PUBLICATIONS_PATH = '/v2/publications/search';
export const ESUMMARY_PATH = '/entrez/eutils/esummary.fcgi';
export const ICITE_PATH = '/api/pubs';

export const routes = {
  projects: (reply, when) => ({ method: 'POST', host: HOSTS.reporter, path: PROJECTS_PATH, when, ...asReply(reply) }),
  publications: (reply, when) => ({ method: 'POST', host: HOSTS.reporter, path: PUBLICATIONS_PATH, when, ...asReply(reply) }),
  esummary: (reply, when) => ({ method: 'POST', host: HOSTS.eutils, path: ESUMMARY_PATH, when, ...asReply(reply) }),
  icite: (reply, when) => ({ method: 'GET', host: HOSTS.icite, path: ICITE_PATH, when, ...asReply(reply) }),
};

function asReply(reply) {
  return Array.isArray(reply) ? { replies: reply } : { reply };
}

/** A RePORTER search response envelope. */
export function reporterPage(results, { total = results.length, offset = 0, limit = results.length, ...meta } = {}) {
  return {
    json: {
      meta: {
        search_id: 'test-search-id',
        total,
        offset,
        limit,
        sort_field: null,
        sort_order: 'ASC',
        sorted_by_relevance: false,
        properties: { URL: 'https:/reporter.nih.gov/search/test-search-id/projects' },
        ...meta,
      },
      results,
    },
  };
}

/**
 * A reply function that pages through `dataset` using the request's
 * offset/limit, reporting `total` (defaults to dataset.length).
 */
export function pagedReply(dataset, { total = dataset.length, ...meta } = {}) {
  return (req) => {
    const offset = req.body?.offset ?? 0;
    const limit = req.body?.limit ?? 50;
    return reporterPage(dataset.slice(offset, offset + limit), { total, offset, limit, ...meta });
  };
}

/** A RePORTER-style error reply. */
export function errorReply(status, json) {
  return { status, json };
}

// ---------------------------------------------------------------------------
// Synthetic RePORTER records
// ---------------------------------------------------------------------------

const IC_NAMES = {
  NCI: 'National Cancer Institute',
  NIMH: 'National Institute of Mental Health',
  NIGMS: 'National Institute of General Medical Sciences',
  NIEHS: 'National Institute of Environmental Health Sciences',
};

let applSeq = 20_000_000;

/** A PI record as RePORTER returns it. */
export function makePI({ profile_id, first, middle = '', last, contact = false, title = null, full_name } = {}) {
  return {
    profile_id,
    first_name: first,
    middle_name: middle,
    last_name: last,
    is_contact_pi: contact,
    full_name: full_name ?? [first, middle, last].filter(Boolean).join(' '),
    title,
  };
}

/**
 * A raw RePORTER project record with the fields the tools read.
 */
export function makeProject({
  appl_id = applSeq++,
  core = 'R01GM000001',
  fy = 2024,
  amount = 100_000,
  sub = null,
  ic = 'NIGMS',
  org = 'UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR',
  city = 'ALBUQUERQUE',
  state = 'NM',
  country = 'UNITED STATES',
  orgType = 'SCHOOLS OF MEDICINE',
  mechanism = 'RP',
  fundingMechanism = 'Non-SBIR/STTR',
  pis = [makePI({ profile_id: 1, first: 'Jane', last: 'Smith', contact: true })],
  title = `Project ${core} FY${fy}${sub ? ` sub ${sub}` : ''}`,
  ...extra
} = {}) {
  const activity = core.slice(0, 3);
  const year = String(Math.max(1, fy - 2000)).padStart(2, '0');
  const contact = pis.find((p) => p.is_contact_pi) || pis[0];
  return {
    appl_id,
    subproject_id: sub,
    fiscal_year: fy,
    project_num: `5${core}-${year}`,
    core_project_num: core,
    project_title: title,
    award_amount: amount,
    activity_code: activity,
    agency_ic_admin: { code: ic, abbreviation: ic, name: IC_NAMES[ic] ?? `${ic} institute` },
    principal_investigators: pis,
    contact_pi_name: contact ? `${contact.last_name}, ${contact.first_name}`.toUpperCase() : null,
    organization: { org_name: org, org_city: city, org_state: state, org_country: country },
    organization_type: { name: orgType, code: '20', is_other: false },
    mechanism_code_dc: mechanism,
    funding_mechanism: fundingMechanism,
    project_start_date: `${fy - 1}-09-01T00:00:00`,
    project_end_date: `${fy + 3}-08-31T00:00:00`,
    budget_start: `${fy - 1}-09-01T00:00:00`,
    budget_end: `${fy}-08-31T00:00:00`,
    is_active: fy >= 2025,
    project_detail_url: `https://reporter.nih.gov/project-details/${appl_id}`,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Server + client
// ---------------------------------------------------------------------------

/**
 * Start the real MCP server wired to a fake fetch and connect an SDK client.
 *
 * @param {object} [options]
 * @param {Route[]} [options.routes]
 * @param {Record<string,string>} [options.env] - Extra environment for loadConfig
 * @param {object} [options.overrides] - Extra createClients overrides
 * @param {boolean} [options.listTools=true] - Call tools/list so the client caches output validators
 */
export async function createTestServer({ routes: routeList = [], env = {}, overrides = {}, listTools = true } = {}) {
  const fake = createFakeFetch(routeList);
  const sleeps = [];
  const config = loadConfig({ CACHE_ENABLED: 'false', ...env });
  const clients = createClients(config, {
    fetch: fake.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    rateLimiter: { acquire: async () => {} },
    ...overrides,
  });
  const server = createServer(config, clients);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Record every server -> client message (the client consumes progress
  // notifications internally, so they are not observable from the client).
  const serverMessages = [];
  const send = serverTransport.send.bind(serverTransport);
  serverTransport.send = async (message, options) => {
    serverMessages.push(structuredClone(message));
    return send(message, options);
  };
  const client = new Client({ name: 'protocol-test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  if (listTools) await client.listTools();

  return {
    client,
    server,
    config,
    clients,
    fake,
    requests: fake.requests,
    sleeps,
    serverMessages,
    /** Server -> client notifications with the given method. */
    notifications: (method) => serverMessages.filter((m) => m.method === method && m.id === undefined),
    /** client.callTool shortcut */
    call: (name, args, options) => client.callTool({ name, arguments: args }, undefined, options),
    close: async () => {
      await client.close().catch(() => {});
      await server.close().catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

/** Text of the first content block. */
export function resultText(result) {
  return result?.content?.[0]?.text ?? '';
}

/** Parse a handler error result: {error: {code, message, ...}}. */
export function toolError(result) {
  return JSON.parse(resultText(result)).error;
}
