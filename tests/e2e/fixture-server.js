/**
 * End-to-end helpers: a local HTTP server standing in for NIH RePORTER (so the
 * spawned MCP server never touches the real network), a clean child-process
 * environment, free-port discovery and process teardown.
 */
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT, fixture } from '../protocol/helpers.js';

export const ENTRY = join(REPO_ROOT, 'src', 'index.js');

/**
 * Start a fake RePORTER API.
 *
 * Default behaviour: POST /v2/projects/search answers with the
 * R33MH125126 fixture, except when criteria.project_nums is ["FAIL500"],
 * which returns RePORTER's HTTP 500 body. Anything else is a 404.
 */
export async function startFixtureServer() {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (status, json) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(json));
    };
    if (req.method === 'POST' && req.url === '/v2/projects/search') {
      if (body?.criteria?.project_nums?.[0] === 'FAIL500') {
        return send(500, { message: 'An unexpected error occurred while processing your request. Please try again later. If the problem persists, contact support.' });
      }
      return send(200, fixture('projects-core-R33MH125126'));
    }
    return send(404, { message: `fixture server: no route for ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** A fresh empty working directory (no .env), removed by the returned cleanup. */
export function makeTempDir(prefix = 'nih-mcp-e2e-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Minimal explicit environment for the spawned server: nothing inherited from
 * the test runner (NODE_OPTIONS, a developer's NIH_API_BASE_URL, DOTENV_PATH...).
 */
export function serverEnv(apiBaseUrl, extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...(apiBaseUrl ? { NIH_API_BASE_URL: apiBaseUrl } : {}),
    NCBI_ENRICHMENT_ENABLED: 'false',
    NCBI_EUTILS_BASE_URL: apiBaseUrl ? `${apiBaseUrl}/eutils` : 'http://127.0.0.1:9/eutils',
    CACHE_ENABLED: 'false',
    NIH_API_MAX_RETRIES: '0',
    NIH_API_TIMEOUT: '5000',
    RATE_LIMIT_REQUESTS_PER_SECOND: '100',
    RATE_LIMIT_BURST_CAPACITY: '100',
    ...extra,
  };
}

/** Find a free TCP port on 127.0.0.1. */
export async function freePort() {
  const srv = createNetServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

/** Kill a child process and wait for it to exit. */
export async function killProcess(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill(signal);
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  await exited;
  clearTimeout(timer);
}
