---
type: Reference
title: "Prompts"
description: "The three MCP prompt templates for investigator portfolios, institution funding overviews and research topic landscapes."
tags: [prompts, workflows]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: prompts-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/prompts.js
    title: "src/prompts.js (prompt templates)"
---

Each prompt returns one user message with step-by-step tool calls for the model to follow.

| Prompt | Arguments | Workflow |
|---|---|---|
| `investigator_portfolio` | `pi_name` (required), `organization` (optional) | `search_pis` to identify the profile, then `summarize_awards` by `pi_profile_ids` grouped by fiscal year, activity code and admin IC, then `get_project` with publications for the main projects |
| `institution_funding_overview` | `organization` (required; the name as it appears in RePORTER), `fiscal_year` (required, e.g. `"2024"`) | `summarize_awards` grouped by IC, activity code, organization and contact PI (checking that the word match pulled in only the intended organizations), then `search_awards` sorted by `award_amount` |
| `research_topic_landscape` | `topic` (required), `fiscal_years` (optional, comma-separated, e.g. `"2022,2023,2024"`) | `summarize_awards` with an `and` text search grouped by fiscal year, IC, organization and activity code, then `search_awards` for representative projects |

Prompt arguments are strings, as MCP requires.[^prompts-source]

[^prompts-source]: src/prompts.js (prompt templates)
