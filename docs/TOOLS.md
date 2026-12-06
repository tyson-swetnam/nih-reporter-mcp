---
type: Reference
title: "Tool, resource and prompt reference"
description: "Overview of the five MCP tools, two resources and three prompts, with links to each tool's full reference."
tags: [tools, reference, overview]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: tools-dir
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/tree/main/src/tools
    title: "src/tools/ (one module per tool)"
---

This page documents nih-reporter-mcp v2.0.0. It is written against the zod schemas in `src/schemas/` and the handlers in `src/tools/`; if this page and the code ever disagree, the code is right.

| Tool | What it does | RePORTER requests per call |
|---|---|---|
| [`search_awards`](tools/search-awards.md) | Search projects (one record per fiscal year) | 1 |
| [`summarize_awards`](tools/summarize-awards.md) | Funding totals and breakdowns for a search | 1 per 500 records analyzed |
| [`get_project`](tools/get-project.md) | One project's full record, fiscal-year history, subprojects, publications | 1 to 5 |
| [`search_pis`](tools/search-pis.md) | Find investigators and summarize their portfolios | 1 per 500 records scanned |
| [`get_publications`](tools/get-publications.md) | PubMed publications linked to projects | 1 or 2, plus PubMed and iCite |

Also available: two [resources](tools/resources.md) and three [prompts](tools/prompts.md).

Every tool follows the [conventions shared by all tools](tools/conventions.md) (errors, record shapes, pagination). `search_awards` and `summarize_awards` take the same [project search criteria](tools/project-criteria.md).[^tools-dir]

[^tools-dir]: src/tools/ (one module per tool)
