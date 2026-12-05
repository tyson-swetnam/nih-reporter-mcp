/**
 * End-to-end: the real server process over stdio, pointed at a local fake
 * RePORTER API. No real network is used.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { ENTRY, killProcess, makeTempDir, serverEnv, startFixtureServer } from './fixture-server.js';

let api;
let tmp;

beforeAll(async () => {
  api = await startFixtureServer();
  tmp = makeTempDir();
});

afterAll(async () => {
  await api?.close();
  tmp?.cleanup();
});

function collect(stream) {
  const chunks = [];
  stream.setEncoding('utf8');
  stream.on('data', (c) => chunks.push(c));
  return () => chunks.join('');
}

describe('stdio transport (SDK client)', () => {
  let client;
  let transport;
  let stderr;

  afterEach(async () => {
    await client?.close().catch(() => {});
    client = undefined;
  });

  async function connect(env, cwd = tmp.dir) {
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [ENTRY],
      cwd,
      env: { ...getDefaultEnvironment(), ...env },
      stderr: 'pipe',
    });
    stderr = collect(transport.stderr);
    client = new Client({ name: 'e2e-stdio', version: '0.0.0' });
    const errors = [];
    client.onerror = (e) => errors.push(e);
    await client.connect(transport);
    return errors;
  }

  it('starts without a .env file, lists the tools, calls search_awards and rejects invalid arguments', async () => {
    const errors = await connect(serverEnv(api.url));
    const before = api.requests.length;

    expect(client.getServerVersion()).toMatchObject({ name: 'nih-reporter-mcp', version: '2.0.0' });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['get_project', 'get_publications', 'search_awards', 'search_pis', 'summarize_awards']);

    const ok = await client.callTool({ name: 'search_awards', arguments: { criteria: { project_nums: ['R33MH125126'], org_states: ['nm'] } } });
    expect(ok.isError).not.toBe(true);
    expect(ok.structuredContent.meta.total).toBe(3);
    expect(ok.structuredContent.results.map((r) => r.fiscal_year)).toEqual([2025, 2024, 2023]);
    expect(JSON.parse(ok.content[0].text)).toEqual(ok.structuredContent);

    // The fake API really received the translated request (proves the base URL was honoured).
    const sent = api.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', url: '/v2/projects/search' });
    expect(sent[0].headers['content-type']).toBe('application/json');
    expect(sent[0].body).toMatchObject({ criteria: { project_nums: ['R33MH125126'], org_states: ['NM'] }, offset: 0, limit: 25 });

    const bad = await client.callTool({ name: 'search_awards', arguments: { criteria: { fiscal_year: [2024] } } });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/Input validation error.*Unrecognized key: "fiscal_year"/s);
    expect(api.requests.length - before).toBe(1); // invalid args never reach the API

    expect(errors).toEqual([]);
    expect(stderr()).toContain('nih-reporter-mcp v2.0.0 running on stdio');
  });

  it('loads settings from DOTENV_PATH when one is provided', async () => {
    const envFile = join(tmp.dir, 'custom.env');
    writeFileSync(envFile, `NIH_API_BASE_URL=${api.url}\n`);
    const errors = await connect(serverEnv(undefined, { DOTENV_PATH: envFile }));
    const before = api.requests.length;
    const res = await client.callTool({ name: 'search_awards', arguments: { criteria: { project_nums: ['R33MH125126'] } } });
    expect(res.isError).not.toBe(true);
    expect(api.requests.length - before).toBe(1);
    expect(errors).toEqual([]);
  });
});

describe('stdio transport (raw process)', () => {
  it('writes only JSON-RPC messages to stdout, even on API errors; diagnostics go to stderr', async () => {
    const child = spawn(process.execPath, [ENTRY], { cwd: tmp.dir, env: serverEnv(api.url), stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    try {
      const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
      send({
        id: 1,
        method: 'initialize',
        params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
      });
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
      send({ id: 3, method: 'tools/call', params: { name: 'search_awards', arguments: { criteria: { project_nums: ['FAIL500'] } } } });
      send({ id: 4, method: 'tools/call', params: { name: 'get_project', arguments: {} } });
      send({ id: 5, method: 'resources/read', params: { uri: 'nih-reporter://reference/codes' } });

      const deadline = Date.now() + 10_000;
      const parsed = () =>
        stdout()
          .split('\n')
          .filter((l) => l.trim());
      while (Date.now() < deadline) {
        const ids = new Set(parsed().map((l) => { try { return JSON.parse(l).id; } catch { return undefined; } }));
        if ([1, 2, 3, 4, 5].every((id) => ids.has(id))) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const lines = parsed();
      const messages = lines.map((line) => {
        let msg;
        expect(() => (msg = JSON.parse(line)), `non-JSON stdout line: ${line}`).not.toThrow();
        expect(msg.jsonrpc).toBe('2.0');
        return msg;
      });
      const byId = Object.fromEntries(messages.filter((m) => m.id !== undefined).map((m) => [m.id, m]));
      expect(Object.keys(byId).map(Number).sort()).toEqual([1, 2, 3, 4, 5]);

      expect(byId[1].result.serverInfo).toMatchObject({ name: 'nih-reporter-mcp', version: '2.0.0' });
      expect(byId[1].result.instructions).toContain('search_awards');
      expect(byId[2].result.tools).toHaveLength(5);

      expect(byId[3].result.isError).toBe(true);
      const apiError = JSON.parse(byId[3].result.content[0].text).error;
      expect(apiError).toMatchObject({ code: 'API_ERROR', status: 500, retryable: false });
      expect(apiError.message).toContain('An unexpected error occurred');

      expect(byId[4].result.isError).toBe(true);
      expect(byId[4].result.content[0].text).toMatch(/exactly one of project_number or appl_id/);

      expect(JSON.parse(byId[5].result.contents[0].text)).toHaveProperty('funding_mechanism');

      expect(stderr()).toContain('running on stdio');
    } finally {
      await killProcess(child);
    }
  });

  it('--help prints usage to stderr only and exits 0', async () => {
    const child = spawn(process.execPath, [ENTRY, '--help'], { cwd: tmp.dir, env: serverEnv(api.url), stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    const code = await new Promise((resolve) => child.once('exit', resolve));
    expect(code).toBe(0);
    expect(stdout()).toBe('');
    expect(stderr()).toMatch(/Usage: nih-reporter-mcp/);
  });
});
