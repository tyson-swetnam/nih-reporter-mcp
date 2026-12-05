---
type: Guide
title: "MCP client configuration"
description: "How to connect the server to Claude Desktop, Claude Code, Cursor, VS Code and other MCP clients over stdio or Streamable HTTP, and every environment variable."
tags: [setup, configuration, clients, http]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:18:41Z" }
sources:
  - id: config-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/config.js
    title: "src/config.js (every environment variable and its default)"
  - id: http-app-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/http-app.js
    title: "src/http-app.js (Streamable HTTP sessions, Origin and Host checks)"
---

How to connect nih-reporter-mcp v2 to MCP clients. The server speaks **stdio** by default and **Streamable HTTP** with `--http`.[^http-app-source]

## Install

Requirements: **Node.js 20.12 or newer** (`node --version`). No API keys are needed.

The package is **not published to npm**, so `npx nih-reporter-mcp` does not work. Use one of these:

**A local clone (recommended).** This is fast to start and easy to update:

```bash
git clone https://github.com/tyson-swetnam/nih-reporter-mcp.git
cd nih-reporter-mcp
npm install
node src/index.js   # prints "nih-reporter-mcp v2.0.0 running on stdio" to stderr; Ctrl+C to stop
```

The examples below use `/absolute/path/to/nih-reporter-mcp/src/index.js`. Replace that with your clone's path.

**npx from GitHub.** No clone needed:

```bash
npx -y github:tyson-swetnam/nih-reporter-mcp
```

The first run downloads and installs the repository, which can take longer than some clients wait for a server to start. If the client reports a startup timeout, run the command once in a terminal first, or use a local clone.

> In client configs, launch the server with `node src/index.js`, **not** `npm start`. npm prints a banner to stdout, and on stdio, stdout is the protocol stream.

## Claude Desktop

Edit the config file, then fully quit and restart Claude Desktop.

| OS | Config file |
|---|---|
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Windows | `%APPDATA%\Claude\claude_desktop_config.json` |

### macOS

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"]
    }
  }
}
```

If Claude Desktop can't find `node` (common with nvm, Homebrew or asdf, because GUI apps don't read your shell profile), use the full path that `which node` prints, e.g. `"command": "/opt/homebrew/bin/node"`.

Using npx from GitHub instead:

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "npx",
      "args": ["-y", "github:tyson-swetnam/nih-reporter-mcp"]
    }
  }
}
```

### Windows

In JSON paths, escape backslashes (`\\`) or use forward slashes.

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["C:\\Users\\you\\nih-reporter-mcp\\src\\index.js"]
    }
  }
}
```

For npx on Windows, launch it through `cmd`:

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "github:tyson-swetnam/nih-reporter-mcp"]
    }
  }
}
```

### Passing settings

Add an `env` block to any server entry. See [Environment variables](#environment-variables).

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"],
      "env": { "NCBI_API_KEY": "your-ncbi-key", "CACHE_TTL": "7200000" }
    }
  }
}
```

## Claude Code

Add the server with the CLI. Everything after `--` is the command that starts the server.

```bash
claude mcp add nih-reporter -- node /absolute/path/to/nih-reporter-mcp/src/index.js

# With environment variables
claude mcp add nih-reporter -e NCBI_API_KEY=your-ncbi-key -- node /absolute/path/to/nih-reporter-mcp/src/index.js

# From GitHub, without a clone
claude mcp add nih-reporter -- npx -y github:tyson-swetnam/nih-reporter-mcp

claude mcp list          # check the connection status
```

Add `--scope user` to make the server available in all your projects, or `--scope project` to write it to the project's `.mcp.json` (in this repository that file is gitignored; share `.mcp.json.example` instead).

### Project `.mcp.json`

A `.mcp.json` file at a project root is picked up by Claude Code when it runs in that directory. This repository ships [`.mcp.json.example`](https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/.mcp.json.example); copy it to start the server from the checkout, using a path relative to the repository root:

```bash
cp .mcp.json.example .mcp.json
```

```json
{
  "mcpServers": {
    "nih-reporter": {
      "type": "stdio",
      "command": "node",
      "args": ["src/index.js"],
      "env": {
        "NIH_API_BASE_URL": "${NIH_API_BASE_URL:-https://api.reporter.nih.gov}",
        "RATE_LIMIT_REQUESTS_PER_SECOND": "${RATE_LIMIT_REQUESTS_PER_SECOND:-1}",
        "CACHE_ENABLED": "${CACHE_ENABLED:-true}",
        "CACHE_TTL": "${CACHE_TTL:-3600000}",
        "NCBI_ENRICHMENT_ENABLED": "${NCBI_ENRICHMENT_ENABLED:-true}",
        "NCBI_API_KEY": "${NCBI_API_KEY:-}"
      }
    }
  }
}
```

Claude Code expands `${VAR}` and `${VAR:-default}` from your environment, so a key such as `NCBI_API_KEY` stays out of the file. An empty value counts as unset. `.mcp.json` itself is gitignored, because MCP configs often contain secrets: keep real keys in your environment or in the local copy, never in the example. In a different project, use an absolute path to `src/index.js` (or the npx form). Claude Code asks for approval before it starts project-scoped servers.

## Cursor, VS Code and other clients

Most clients use the same `command` / `args` / `env` shape. Only the file location and top-level key differ, so check your client's MCP documentation.

**Cursor:** `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"]
    }
  }
}
```

**VS Code (Copilot agent mode):** `.vscode/mcp.json`. Note the top-level key is `servers`:

```json
{
  "servers": {
    "nih-reporter": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"]
    }
  }
}
```

Other stdio clients (Cline, Windsurf, Zed, ...) take the same command: `node /absolute/path/to/nih-reporter-mcp/src/index.js`.

## Streamable HTTP mode

Use HTTP when the client connects by URL, or when several clients should share one process. All requests in one process share a single NIH rate limiter and cache.

```bash
npm run start:http                                # http://127.0.0.1:3000/mcp
node src/index.js --http --port 8080              # different port
MCP_HTTP_PORT=8080 node src/index.js --http       # same, using env
MCP_TRANSPORT=http node src/index.js              # HTTP mode without the flag
```

| Route | Behavior |
|---|---|
| `POST /mcp` | MCP Streamable HTTP endpoint. `initialize` opens a session (`Mcp-Session-Id` response header); later requests send that header. |
| `GET /mcp` | Server-to-client SSE stream for a session |
| `DELETE /mcp` | Ends a session |

Sessions let a client cancel a long tool call: the cancellation reaches the server instance running it, which stops paging NIH. Idle sessions close after `MCP_HTTP_SESSION_TTL_MS`; at most `MCP_HTTP_MAX_SESSIONS` are open at once.
| `GET /healthz` | `{"status":"ok","name":"nih-reporter-mcp","version":"2.0.0"}` |

Point the client at `http://127.0.0.1:3000/mcp`:

```bash
claude mcp add --transport http nih-reporter http://127.0.0.1:3000/mcp
```

```json
{ "servers": { "nih-reporter": { "type": "http", "url": "http://127.0.0.1:3000/mcp" } } }
```

The second example is the VS Code form. Cursor takes `{"mcpServers": {"nih-reporter": {"url": "http://127.0.0.1:3000/mcp"}}}`. For Claude Desktop, use the stdio config above.

**Security.**
- **DNS-rebinding protection.** The server binds to `127.0.0.1` by default. When it is bound to `127.0.0.1`, `localhost` or `::1`, requests whose `Host` header isn't `localhost`, `127.0.0.1` or `[::1]` are refused with 403. Connect with one of those host names, not a machine name or LAN IP.
- **Origin check.** A request with an `Origin` header must come from `http(s)://localhost:PORT`, `127.0.0.1:PORT`, `[::1]:PORT` or an origin listed in `MCP_HTTP_ALLOWED_ORIGINS`; others get 403. Requests without `Origin` (non-browser clients) are allowed.
- **Other interfaces.** `MCP_HTTP_HOST=0.0.0.0` (or `--host 0.0.0.0`) listens on all interfaces. Any host other than `127.0.0.1`, `localhost` or `::1` **turns off** the Host-header check unless you set `MCP_HTTP_ALLOWED_HOSTS` (for example `MCP_HTTP_ALLOWED_HOSTS=myserver.lan`); for `0.0.0.0` and `::` the SDK also logs a warning.
- **Errors.** Malformed or oversized (>100 KB) JSON bodies get JSON-RPC errors (-32700 / -32600), never an HTML error page.
- **No authentication.** The HTTP endpoint has none. Don't expose it to untrusted networks without an authenticating reverse proxy in front.

## MCP Inspector

```bash
npm run inspect
```

This runs `npx @modelcontextprotocol/inspector node src/index.js` and opens the Inspector web UI. There you can list tools, resources and prompts, call tools with JSON arguments, and see `structuredContent`.

To inspect HTTP mode, start `npm run start:http` in one terminal and `npx @modelcontextprotocol/inspector` in another. Then choose the **Streamable HTTP** transport and connect to `http://127.0.0.1:3000/mcp`.

## Environment variables

All variables are optional. Set them in the client's `env` block or in a `.env` file.

The `.env` file is read from the **current working directory** of the server process, or from the path in `DOTENV_PATH`. Clients often start servers in a different directory, so prefer the `env` block, or set `DOTENV_PATH` to an absolute path.

| Variable | Default | Purpose |
|---|---|---|
| `NIH_API_BASE_URL` | `https://api.reporter.nih.gov` | RePORTER API base URL |
| `NIH_API_TIMEOUT` | `60000` | RePORTER per-attempt timeout (ms) |
| `NIH_API_MAX_RETRIES` | `3` | RePORTER retries for 429, 502, 503, 504, timeouts and network errors |
| `RATE_LIMIT_REQUESTS_PER_SECOND` | `1` | RePORTER request rate. NIH asks for at most 1 per second. |
| `RATE_LIMIT_BURST_CAPACITY` | `1` | RePORTER burst size |
| `NCBI_ENRICHMENT_ENABLED` | `true` | PubMed metadata for publications; `false` turns it off |
| `NCBI_EUTILS_BASE_URL` | `https://eutils.ncbi.nlm.nih.gov/entrez/eutils` | E-utilities base URL |
| `NCBI_API_KEY` | none | NCBI API key. Raises the PubMed rate from 2.5 to 9 requests per second. |
| `NCBI_EMAIL` | none | Contact email sent to NCBI. Sent only if you set it. |
| `NCBI_TIMEOUT` | `30000` | PubMed and iCite timeout (ms) |
| `CACHE_ENABLED` | `true` | In-memory response caches (RePORTER, and per-PMID PubMed/iCite) |
| `CACHE_TTL` | `3600000` | Cache lifetime (ms) |
| `CACHE_MAX_SIZE` | `500` | Maximum cached RePORTER responses |
| `CACHE_MAX_BYTES` | `50000000` | Approximate memory cap for cached RePORTER responses |
| `CACHE_PMID_MAX_SIZE` | `10000` | Maximum per-PMID PubMed / iCite entries |
| `MCP_TRANSPORT` | stdio | Set to `http` to use HTTP mode without `--http` |
| `MCP_HTTP_HOST` | `127.0.0.1` | HTTP bind address (`--host` overrides it) |
| `MCP_HTTP_PORT` | `3000` | HTTP port (`--port` overrides it) |
| `MCP_HTTP_ALLOWED_ORIGINS` | none | Extra allowed browser origins, comma-separated |
| `MCP_HTTP_ALLOWED_HOSTS` | none | `Host` header allow-list for non-localhost binds, comma-separated |
| `MCP_HTTP_SESSION_TTL_MS` | `1800000` | Idle HTTP session timeout (ms) |
| `MCP_HTTP_MAX_SESSIONS` | `100` | Maximum open HTTP sessions |
| `DOTENV_PATH` | `.env` | Path of the `.env` file to load |

Boolean variables count as false when set to `false`, `0`, `no` or `off`; any other value counts as true. A numeric variable that doesn't parse falls back to its default.[^config-source]

Command-line flags: `--http`, `--port <n>`, `--host <addr>`, `-h` / `--help`.

## Troubleshooting

**The server connects, then fails with parse errors, or never shows up.** In stdio mode, stdout carries JSON-RPC, and anything else written to it breaks the connection. The server itself logs only to stderr. Check for these:
- launching through `npm start` or `npm run` (npm prints a banner)
- wrapper scripts that `echo`
- shell profiles that print output

Launch `node` directly.

**Wrong Node version.** Node below 20.12 isn't supported (the server uses `process.loadEnvFile`, and its dependencies need modern Node). GUI clients may find a different `node` than your terminal does. Put the absolute path to a recent `node` in `command`.

**Where the logs are.** Startup messages and errors go to stderr, which clients usually save:
- Claude Desktop on macOS: `~/Library/Logs/Claude/mcp-server-nih-reporter.log`
- Claude Desktop on Windows: `%APPDATA%\Claude\logs\`

Running `node /absolute/path/to/nih-reporter-mcp/src/index.js` in a terminal should print `nih-reporter-mcp v2.0.0 running on stdio`.

**Calls are slow.** This is expected. The server enforces NIH's limit of 1 request per second.
- `summarize_awards` makes one request per 500 records, so `max_records: 10000` takes at least 20 seconds.
- Deep pagination: NIH answers small pages at offsets near 10,000+ very slowly, so the server requests 500-record pages there and slices them; deep pages take a few seconds.
- Narrow the criteria (by fiscal year, for example) instead.
- Repeated calls are served from the 1-hour cache.
- Raising `RATE_LIMIT_REQUESTS_PER_SECOND` above 1 goes against NIH policy and can get your IP blocked.

**`RATE_LIMIT` or `TIMEOUT` errors.** The server already retries with backoff. If errors persist:
- Check that no other process on the same IP (another server instance or a script) is using NIH's quota. Each server process has its own limiter.
- With HTTP mode, run one shared process instead of several.

**HTTP mode returns 403.** The `Host` header wasn't `localhost`, `127.0.0.1` or `[::1]`. See [Streamable HTTP mode](#streamable-http-mode).

**`Input validation error` from a tool.** The arguments didn't match the tool's schema: an unknown key, an empty array, or a bad code. This is deliberate, because RePORTER silently ignores bad criteria and returns the whole database. See [TOOLS.md](../TOOLS.md) for exact parameters and [API_NOTES.md](../API_NOTES.md) for why.

[^config-source]: src/config.js (every environment variable and its default)
[^http-app-source]: src/http-app.js (Streamable HTTP sessions, Origin and Host checks)
