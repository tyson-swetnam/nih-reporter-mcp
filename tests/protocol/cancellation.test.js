/**
 * Cancellation: an MCP client's notifications/cancelled must abort the
 * upstream fetch and stop further paging, both over an in-memory transport
 * and over Streamable HTTP (where it only works with sessions: a stateless
 * server would build a fresh McpServer for the cancel POST and drop it).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../../src/config.js';
import { createClients, createServer } from '../../src/server.js';
import { createHttpApp } from '../../src/http-app.js';

/** A fetch that never answers; it rejects only when its signal aborts. */
function hangingFetch() {
  const calls = [];
  const fetch = (url, init) => {
    calls.push({ url: String(url), signal: init.signal, body: init.body });
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
  };
  return { fetch, calls };
}

const waitFor = async (predicate, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function makeClients(fetch) {
  const config = loadConfig({ CACHE_ENABLED: 'false' });
  const clients = createClients(config, { fetch, sleep: async () => {}, rateLimiter: { acquire: async () => {} } });
  return { config, clients };
}

const SUMMARIZE = { name: 'summarize_awards', arguments: { criteria: { fiscal_years: [2024] }, max_records: 5000 } };

async function expectCancelledUpstream(client, calls) {
  const controller = new AbortController();
  const pending = client.callTool(SUMMARIZE, undefined, { signal: controller.signal });
  await waitFor(() => calls.length === 1);
  expect(calls[0].signal.aborted).toBe(false);
  controller.abort('user cancelled');
  await expect(pending).rejects.toThrow();
  // The server-side handler's signal fires and aborts the in-flight fetch...
  await waitFor(() => calls[0].signal.aborted);
  // ...and no further pages are requested.
  await new Promise((r) => setTimeout(r, 100));
  expect(calls).toHaveLength(1);
}

describe('request cancellation', () => {
  const cleanups = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()();
  });

  it('in-memory: cancelling summarize_awards aborts the RePORTER fetch and stops paging', async () => {
    const { fetch, calls } = hangingFetch();
    const { config, clients } = makeClients(fetch);
    const server = createServer(config, clients);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'cancel-test', version: '0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    await expectCancelledUpstream(client, calls);
  });

  it('Streamable HTTP: the cancel notification reaches the session that owns the request', async () => {
    const { fetch, calls } = hangingFetch();
    const { config, clients } = makeClients(fetch);
    const { app, sessions, closeAll } = createHttpApp(config, clients, { port: 0, host: '127.0.0.1' });
    const listener = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const client = new Client({ name: 'cancel-test-http', version: '0' });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${listener.address().port}/mcp`));
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close().catch(() => {});
      await closeAll();
      listener.closeAllConnections?.();
      await new Promise((r) => listener.close(r));
    });
    expect(sessions.size).toBe(1);
    await expectCancelledUpstream(client, calls);
  });
});

describe('HTTP session lifecycle', () => {
  it('sweeps idle sessions after the TTL and caps open sessions', async () => {
    let clock = 1_000_000;
    const { fetch } = hangingFetch();
    const config = loadConfig({ CACHE_ENABLED: 'false', MCP_HTTP_SESSION_TTL_MS: '1000', MCP_HTTP_MAX_SESSIONS: '1' });
    const clients = createClients(config, { fetch });
    const { app, sessions, sweep, closeAll } = createHttpApp(config, clients, { port: 0, host: '127.0.0.1', now: () => clock });
    const listener = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url = new URL(`http://127.0.0.1:${listener.address().port}/mcp`);
    try {
      const a = new Client({ name: 'a', version: '0' });
      await a.connect(new StreamableHTTPClientTransport(url));
      expect(sessions.size).toBe(1);

      // A second session is refused while the first is live (max 1).
      const b = new Client({ name: 'b', version: '0' });
      await expect(b.connect(new StreamableHTTPClientTransport(url))).rejects.toThrow();

      // Once idle beyond the TTL, the first session is swept.
      clock += 1001;
      expect(await sweep()).toBe(1);
      expect(sessions.size).toBe(0);
      await expect(a.listTools()).rejects.toThrow();
      await a.close().catch(() => {});

      const c = new Client({ name: 'c', version: '0' });
      await c.connect(new StreamableHTTPClientTransport(url));
      expect(sessions.size).toBe(1);
      await c.close();
    } finally {
      await closeAll();
      listener.closeAllConnections?.();
      await new Promise((r) => listener.close(r));
    }
  });
});

describe('HTTP app routing (in-process)', () => {
  let listener;
  let base;
  let app;
  const start = async (env = {}) => {
    const config = loadConfig({ CACHE_ENABLED: 'false', ...env });
    app = createHttpApp(config, createClients(config, { fetch: hangingFetch().fetch }), { port: 0, host: '127.0.0.1' });
    listener = await new Promise((resolve) => {
      const s = app.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${listener.address().port}/mcp`;
  };
  afterEach(async () => {
    await app?.closeAll();
    listener?.closeAllConnections?.();
    if (listener) await new Promise((r) => listener.close(r));
    listener = undefined;
  });
  const post = (body, headers = {}) =>
    fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body });
  const INIT = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
  });

  it('maps body errors, missing sessions and unknown sessions to JSON-RPC errors', async () => {
    await start();
    expect((await post('{bad')).status).toBe(400);
    expect((await post(JSON.stringify({ pad: 'x'.repeat(200_000) }))).status).toBe(413);
    expect((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }))).status).toBe(400);
    expect((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), { 'mcp-session-id': 'nope' })).status).toBe(404);
    for (const method of ['GET', 'DELETE']) {
      expect((await fetch(base, { method })).status).toBe(400);
      expect((await fetch(base, { method, headers: { 'mcp-session-id': 'nope' } })).status).toBe(404);
    }
  });

  it('enforces the Origin allow-list, including configured extra origins', async () => {
    await start({ MCP_HTTP_ALLOWED_ORIGINS: 'https://app.example' });
    expect((await post(INIT, { origin: 'https://evil.example' })).status).toBe(403);
    const ok = await post(INIT, { origin: 'https://app.example' });
    expect(ok.status).toBe(200);
    await ok.text();
    expect(app.sessions.size).toBe(1);
  });

  it('refuses new sessions at the cap with 503', async () => {
    await start({ MCP_HTTP_MAX_SESSIONS: '1' });
    const first = await post(INIT);
    await first.text();
    const second = await post(INIT);
    expect(second.status).toBe(503);
    expect(await second.json()).toMatchObject({ error: { message: expect.stringMatching(/Too many/) } });
  });
});
