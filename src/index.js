#!/usr/bin/env node
/**
 * NIH RePORTER MCP server entry point.
 *
 *   nih-reporter-mcp            # stdio transport (default; for Claude Desktop/Code etc.)
 *   nih-reporter-mcp --http     # Streamable HTTP transport on MCP_HTTP_HOST:MCP_HTTP_PORT/mcp
 *
 * IMPORTANT: In stdio mode stdout carries the JSON-RPC stream. Never write to
 * stdout here; all diagnostics go to stderr.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { createClients, createServer } from './server.js';

function loadDotEnv() {
  const path = process.env.DOTENV_PATH || '.env';
  if (existsSync(path)) {
    try {
      process.loadEnvFile(path);
    } catch (error) {
      console.error(`Warning: could not load ${path}: ${error.message}`);
    }
  }
}

async function startStdio(config, clients) {
  const server = createServer(config, clients);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${config.server.name} v${config.server.version} running on stdio`);
  const shutdown = async () => {
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function startHttp(config, clients, { port, host }) {
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { createMcpExpressApp } = await import('@modelcontextprotocol/sdk/server/express.js');
  const app = createMcpExpressApp({ host });

  // Stateless mode: a fresh McpServer + transport per request. The API clients
  // (rate limiter + cache) are shared so NIH's 1 req/s limit holds globally.
  app.post('/mcp', async (req, res) => {
    const server = createServer(config, clients);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('Error handling MCP request:', error);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  });
  const methodNotAllowed = (_req, res) =>
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server)' }, id: null });
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);
  app.get('/healthz', (_req, res) => res.json({ status: 'ok', name: config.server.name, version: config.server.version }));

  await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, (error) => (error ? reject(error) : resolve(listener)));
    listener.on('error', reject);
  });
  console.error(`${config.server.name} v${config.server.version} listening on http://${host}:${port}/mcp`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      http: { type: 'boolean', default: false },
      port: { type: 'string' },
      host: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    console.error('Usage: nih-reporter-mcp [--http] [--port 3000] [--host 127.0.0.1]');
    return;
  }

  loadDotEnv();
  const config = loadConfig(process.env);
  const clients = createClients(config);

  if (values.http || process.env.MCP_TRANSPORT === 'http') {
    await startHttp(config, clients, {
      port: values.port ? Number(values.port) : config.http.port,
      host: values.host || config.http.host,
    });
  } else {
    await startStdio(config, clients);
  }
}

main().catch((error) => {
  console.error('Fatal error starting NIH RePORTER MCP server:', error);
  process.exit(1);
});
