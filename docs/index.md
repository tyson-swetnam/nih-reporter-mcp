---
okf_version: "0.3"
title: "nih-reporter-mcp documentation"
description: "Documentation for nih-reporter-mcp, an MCP server for the NIH RePORTER API: setup, the five tools and their inputs and outputs, and how the RePORTER, PubMed and iCite APIs really behave. Use it to configure the server or to understand its results."
license: MIT
---

# Start here

* [Getting started](guides/getting-started.md) - Install nih-reporter-mcp and connect it to Claude Desktop or Claude Code in a few minutes.
* [MCP client configuration](guides/client-configuration.md) - How to connect the server to Claude Desktop, Claude Code, Cursor, VS Code and other MCP clients over stdio or Streamable HTTP, and every environment variable.

# Reference

* [Tool, resource and prompt reference](TOOLS.md) - Overview of the five MCP tools, two resources and three prompts, with links to each tool's full reference.
* [NIH RePORTER, PubMed and iCite: API behavior notes](API_NOTES.md) - How the RePORTER, PubMed and iCite APIs actually behave, as observed in live probes, including the silent-failure traps the server guards against.

# Directories

* [Tools](tools/index.md) - One page per MCP tool, plus the shared conventions, search criteria, resources and prompts.
* [Guides](guides/index.md) - Installing the server and connecting MCP clients.
* [Research](research/index.md) - Evidence from live probes of the NIH RePORTER API, and the official OpenAPI spec.
* [Archive](archive/index.md) - Documentation of the 1.x server, kept for history only.

# Moved

* [MCP client configuration (moved)](MCP_CLIENT_CONFIG.md) - This page moved to guides/client-configuration.md.
