/**
 * End-to-end: the real server process in stateless Streamable HTTP mode,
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

describe('Streamable HTTP transport (stateless)', () => {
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

  it('stays usable for independent clients (no session state)', async () => {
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

  it.each(['GET', 'DELETE'])('%s /mcp -> 405 JSON-RPC error', async (method) => {
    const res = await fetch(`${base}/mcp`, { method, headers: { accept: 'application/json, text/event-stream' } });
    expect(res.status).toBe(405);
    const body = await res.json();
    expect(body).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 }, id: null });
    expect(body.error.message).toMatch(/Method not allowed/);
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
