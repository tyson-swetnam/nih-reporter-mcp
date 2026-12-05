/**
 * Streamable HTTP transport (stateful sessions).
 *
 * Each MCP session gets its own McpServer + transport, kept in a map keyed by
 * the Mcp-Session-Id header. Sessions are needed so a client's
 * notifications/cancelled reaches the server that owns the in-flight request
 * (a stateless server would build a fresh McpServer for the cancel POST and
 * drop it, leaving a long scan paging NIH). The API clients (rate limiters +
 * caches) are shared by every session, so NIH's 1 request/second limit holds
 * for the whole process.
 *
 * Security: Host header validation (DNS rebinding protection) comes from the
 * SDK's createMcpExpressApp for localhost binds, or MCP_HTTP_ALLOWED_HOSTS;
 * Origin is validated here as the Streamable HTTP spec requires.
 */
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from './server.js';

const rpcError = (res, status, code, message) => res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

/** Origins always allowed for a server listening on `port`. */
export function defaultAllowedOrigins(port) {
  return ['localhost', '127.0.0.1', '[::1]'].flatMap((h) => [`http://${h}:${port}`, `https://${h}:${port}`]);
}

/**
 * Build the Express app.
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {ReturnType<import('./server.js').createClients>} clients
 * @param {{port: number, host: string, now?: () => number}} options
 * @returns {{app: import('express').Express, sessions: Map<string, object>, sweep: () => Promise<number>, closeAll: () => Promise<void>}}
 */
export function createHttpApp(config, clients, { port, host, now = () => Date.now() }) {
  const { allowedHosts = [], allowedOrigins = [], sessionTtlMs = 1_800_000, maxSessions = 100 } = config.http ?? {};
  const app = createMcpExpressApp(allowedHosts.length ? { host, allowedHosts } : { host });
  const origins = new Set([...defaultAllowedOrigins(port), ...allowedOrigins]);

  /** @type {Map<string, {server: object, transport: StreamableHTTPServerTransport, lastSeen: number}>} */
  const sessions = new Map();

  const closeSession = async (id) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    await session.transport.close().catch(() => {});
    await session.server.close().catch(() => {});
  };

  /** Close sessions idle for longer than the TTL; returns how many were closed. */
  const sweep = async () => {
    const cutoff = now() - sessionTtlMs;
    const stale = [...sessions].filter(([, s]) => s.lastSeen < cutoff).map(([id]) => id);
    await Promise.all(stale.map(closeSession));
    return stale.length;
  };

  // Origin validation: a request with an Origin header must come from an allowed origin.
  app.use('/mcp', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return rpcError(res, 403, -32000, `Forbidden origin: ${origin}`);
    return next();
  });

  app.post('/mcp', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    try {
      if (sessionId) {
        const session = sessions.get(sessionId);
        if (!session) return rpcError(res, 404, -32001, 'Session not found');
        session.lastSeen = now();
        return await session.transport.handleRequest(req, res, req.body);
      }
      if (!isInitializeRequest(req.body)) {
        return rpcError(res, 400, -32000, 'Bad Request: no Mcp-Session-Id header; the first request must be initialize');
      }
      await sweep();
      if (sessions.size >= maxSessions) return rpcError(res, 503, -32000, 'Too many open sessions; try again later');

      const server = createServer(config, clients);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { server, transport, lastSeen: now() });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      await server.connect(transport);
      return await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('Error handling MCP request:', error?.message ?? error);
      if (!res.headersSent) return rpcError(res, 500, -32603, 'Internal server error');
      return undefined;
    }
  });

  // GET opens the server-to-client SSE stream; DELETE ends the session.
  const existingSession = async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (!sessionId) return rpcError(res, 400, -32000, 'Bad Request: missing Mcp-Session-Id header');
    const session = sessions.get(sessionId);
    if (!session) return rpcError(res, 404, -32001, 'Session not found');
    session.lastSeen = now();
    try {
      await session.transport.handleRequest(req, res);
      if (req.method === 'DELETE') await closeSession(sessionId);
    } catch (error) {
      console.error('Error handling MCP request:', error?.message ?? error);
      if (!res.headersSent) rpcError(res, 500, -32603, 'Internal server error');
    }
    return undefined;
  };
  app.get('/mcp', existingSession);
  app.delete('/mcp', existingSession);

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', name: config.server.name, version: config.server.version }));

  // JSON-RPC errors instead of Express's HTML error page (which leaks stack traces and paths).
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.parse.failed') return rpcError(res, 400, -32700, 'Parse error: invalid JSON');
    if (err?.type === 'entity.too.large') return rpcError(res, 413, -32600, 'Request body too large');
    console.error('HTTP error:', err?.message ?? err);
    return rpcError(res, Number.isInteger(err?.status) && err.status >= 400 ? err.status : 500, -32603, 'Internal server error');
  });

  const closeAll = async () => {
    await Promise.all([...sessions.keys()].map(closeSession));
  };

  return { app, sessions, sweep, closeAll };
}
