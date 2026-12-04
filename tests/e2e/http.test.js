/**
 * End-to-end: the real server process in Streamable HTTP mode (stateful sessions),
 * pointed at a local fake RePORTER API. No real network is used.
 */
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ENTRY, freePort, killProcess, makeTempDir, serverEnv, startFixtureServer } from './fixture-server.js';

let api;
let tmp;
let child;
let base;
let stderr = '';

async function waitForHealthy(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}): ${stderr}`);
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`server not healthy within ${timeoutMs} ms: ${lastError?.message} ${stderr}`);
}

async function connectClient() {
  const client = new Client({ name: 'e2e-http', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
}

beforeAll(async () => {
  api = await startFixtureServer();
  tmp = makeTempDir();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [ENTRY, '--http', '--port', String(port), '--host', '127.0.0.1'], {
    cwd: tmp.dir,
    env: serverEnv(api.url),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => (stderr += c));
  await waitForHealthy(`${base}/healthz`);
});

afterAll(async () => {
  await killProcess(child);
  await api?.close();
  tmp?.cleanup();
});

describe('Streamable HTTP transport', () => {
  it('GET /healthz reports status, name and version', async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', name: 'nih-reporter-mcp', version: '2.0.0' });
    expect(stderr).toContain(`listening on ${base}/mcp`);
  });

  it('serves MCP over POST /mcp: initialize, list tools, call a tool', async () => {
    const client = await connectClient();
    try {
      expect(client.getServerVersion()).toMatchObject({ name: 'nih-reporter-mcp', version: '2.0.0' });
      expect(client.getInstructions()).toContain('get_publications');
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(5);

      const before = api.requests.length;
      const res = await client.callTool({ name: 'search_awards', arguments: { criteria: { project_nums: ['R33MH125126'] }, sort: { field: 'fiscal_year' } } });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent.results).toHaveLength(3);
      expect(res.structuredContent.meta.sort).toBe('fiscal_year desc');
      const sent = api.requests.slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toMatchObject({ criteria: { project_nums: ['R33MH125126'] }, sort_field: 'fiscal_year', sort_order: 'desc' });

      const bad = await client.callTool({ name: 'search_awards', arguments: { criteria: {} } });
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toMatch(/at least one search criterion/);
      expect(api.requests.length - before).toBe(1);

      const err = await client.callTool({ name: 'search_awards', arguments: { criteria: { project_nums: ['FAIL500'] } } });
      expect(err.isError).toBe(true);
      expect(JSON.parse(err.content[0].text).error).toMatchObject({ code: 'API_ERROR', status: 500 });
    } finally {
      await client.close();
    }
  });

  it('keeps independent clients in separate sessions', async () => {
    const a = await connectClient();
    const b = await connectClient();
    try {
      const [ra, rb] = await Promise.all([a.listResources(), b.listPrompts()]);
      expect(ra.resources).toHaveLength(2);
      expect(rb.prompts).toHaveLength(3);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it.each(['GET', 'DELETE'])('%s /mcp without a session -> 400 JSON-RPC error', async (method) => {
    const res = await fetch(`${base}/mcp`, { method, headers: { accept: 'application/json, text/event-stream' } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000, message: expect.stringMatching(/Mcp-Session-Id/) }, id: null });
  });

  const post = (body, headers = {}) =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body,
    });

  it('rejects a non-initialize POST without a session (400) and an unknown session (404)', async () => {
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect((await post(ping)).status).toBe(400);
    const res = await post(ping, { 'mcp-session-id': 'no-such-session' });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: -32001 } });
  });

  it('answers malformed and oversized JSON with JSON-RPC errors, not an HTML page', async () => {
    const bad = await post('{bad');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('content-type')).toMatch(/application\/json/);
    const body = await bad.text();
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: '2.0', error: { code: -32700 }, id: null });
    expect(body).not.toMatch(/node_modules|at /);

    const big = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(200_000) } }));
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ error: { code: -32600 } });
  });

  it('rejects a foreign Origin (403) and accepts a localhost Origin', async () => {
    const init = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'origin-test', version: '0' } },
    });
    const evil = await post(init, { origin: 'https://evil.example.com' });
    expect(evil.status).toBe(403);
    expect(await evil.json()).toMatchObject({ error: { message: expect.stringMatching(/origin/i) } });
    const local = await post(init, { origin: base });
    expect(local.status).toBe(200);
    const sessionId = local.headers.get('mcp-session-id');
    expect(sessionId).toBeTruthy();
    await local.text();
    const del = await fetch(`${base}/mcp`, { method: 'DELETE', headers: { 'mcp-session-id': sessionId } });
    expect(del.status).toBe(200);
    expect((await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }), { 'mcp-session-id': sessionId })).status).toBe(404);
  });

  it('rejects a foreign Host header (DNS rebinding protection)', async () => {
    const { request } = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const url = new URL(`${base}/mcp`);
      const req = request(
        { host: url.hostname, port: url.port, path: '/mcp', method: 'POST', headers: { host: 'evil.example.com', 'content-type': 'application/json', accept: 'application/json, text/event-stream' } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    });
    expect(status).toBe(403);
  });

  it('never writes to stdout in HTTP mode either', async () => {
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    const client = await connectClient();
    await client.listTools();
    await client.close();
    expect(out).toBe('');
  });
});
