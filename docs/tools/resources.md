---
type: Reference
title: "Resources"
description: "The two MCP resources the server exposes: the search guide (Markdown) and the reference code lists (JSON)."
tags: [resources, reference]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-06T19:13:46Z" }
sources:
  - id: resources-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/resources.js
    title: "src/resources.js (resource definitions)"
  - id: server-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/server.js
    title: "src/server.js (server instructions and registration)"
---

| URI | Name | MIME type | Contents |
|---|---|---|---|
| `nih-reporter://guide/search` | `search-guide` | `text/markdown` | Key concepts (fiscal-year records, core numbers, subprojects), the matching rules for each filter, and the paging and rate limits |
| `nih-reporter://reference/codes` | `reference-codes` | `application/json` | `funding_mechanism`, `award_types` and `covid_response` code lists, the allowed `sort_fields`, plus `agencies_examples` and `common_activity_codes` with descriptions[^resources-source] |

The server's `instructions` (sent when a client connects) summarize the tools and point to the search guide.[^server-source]

[^resources-source]: src/resources.js (resource definitions)
[^server-source]: src/server.js (server instructions and registration)
