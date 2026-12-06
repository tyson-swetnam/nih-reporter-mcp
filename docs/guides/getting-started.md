---
type: Guide
title: "Getting started"
description: "Install nih-reporter-mcp and connect it to Claude Desktop or Claude Code in a few minutes."
tags: [setup, quickstart]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: readme
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/README.md
    title: "README.md"
---

nih-reporter-mcp is an [MCP](https://modelcontextprotocol.io) server for the [NIH RePORTER API](https://api.reporter.nih.gov/). It lets AI assistants search federally funded research projects, summarize funding, look up investigators and list linked publications.[^readme]

Requires **Node.js 20.12 or newer**. No API key is needed: the RePORTER API is public.

## Option A: run straight from GitHub with npx

```bash
npx -y github:tyson-swetnam/nih-reporter-mcp
```

The server speaks MCP on stdio. On its own it just waits for a client, so normally you let your MCP client launch it (see below).

## Option B: clone and install

```bash
git clone https://github.com/tyson-swetnam/nih-reporter-mcp.git
cd nih-reporter-mcp
npm install
npm start            # stdio
npm run inspect      # open the MCP Inspector against the local server
```

## Claude Desktop

Edit `claude_desktop_config.json`. On macOS it is in `~/Library/Application Support/Claude/`; on Windows it is in `%APPDATA%\Claude\`.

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

To run a local clone instead:

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"],
      "env": { "NCBI_API_KEY": "optional-ncbi-key" }
    }
  }
}
```

On Windows, launch npx through `cmd`: `"command": "cmd", "args": ["/c", "npx", "-y", "github:tyson-swetnam/nih-reporter-mcp"]` (see [MCP client configuration](client-configuration.md#windows)). Put settings in the `env` block. Claude Desktop does not start the server in the repo directory, so a relative `.env` file there will not be found unless you set an absolute `DOTENV_PATH`.

## Claude Code

```bash
# From GitHub
claude mcp add nih-reporter -- npx -y github:tyson-swetnam/nih-reporter-mcp

# From a local clone, with an optional NCBI key, available in all your projects
claude mcp add nih-reporter -s user -e NCBI_API_KEY=your-key -- node /absolute/path/to/nih-reporter-mcp/src/index.js
```

Inside this repository, run `cp .mcp.json.example .mcp.json` to register the local server (`node src/index.js`) for Claude Code. `.mcp.json` is gitignored because MCP configs often hold API keys; the example uses `${VAR:-default}` placeholders that Claude Code expands from your environment.

## Next steps

- [MCP client configuration](client-configuration.md): every client, HTTP mode and all environment variables.
- [Tool, resource and prompt reference](../TOOLS.md): what each tool takes and returns.
- [API behavior notes](../API_NOTES.md): why some results look surprising, and how the server guards against RePORTER's silent failures.

[^readme]: README.md
