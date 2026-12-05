---
type: MCP Tool
title: "get_project"
description: "Full details for one project: the most recent fiscal-year record, its funding history, and optionally subprojects and linked publications."
resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/get-project.js
tags: [tools, projects, history, publications]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: tool-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/get-project.js
    title: "src/tools/get-project.js (lookup, history, subprojects)"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

Full details for one project: the most recent fiscal-year record, the funding history across fiscal years, and optionally subprojects and linked publications.

## Input

Give **exactly one** of `project_number` or `appl_id`.

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `project_number` | string | | ≥ 3 chars; no `*` wildcards. Full (`"5R01GM123456-06"`) or core (`"R01GM123456"`) number. For wildcards, use `search_awards` with `project_nums`. |
| `appl_id` | int | | Positive. Identifies one fiscal-year record. |
| `include_subprojects` | boolean | `false` | List the subprojects of a multi-project award for the same fiscal year. |
| `include_publications` | boolean | `false` | Add publications linked to the core project, enriched from PubMed. |
| `publication_limit` | int | 25 | 1 to 500. Most link rows to fetch, most recent PMIDs first. |

## Behavior

Requests are made in this order:

1. **Primary record.**
   - By `project_number`: searches `project_nums` with `exclude_subprojects: true`, up to 100 records sorted by fiscal year descending. If nothing matches (the number may identify only subprojects), it searches again without `exclude_subprojects`.
   - By `appl_id`: searches `appl_ids`.
   - Nothing found returns a `NOT_FOUND` error.[^tool-source]
   - The most recent fiscal year becomes `project`, a detail record. If a number matched several fiscal-year records, a note says which year is shown.
2. **Fiscal-year history.**
   - When the query was the core number itself, the records from step 1 are the history, unless more records matched than step 1 returned; then the full history request below is made.
   - Otherwise (a full number or `appl_id`), more requests fetch the core number's records:
     - For a parent award: one request for up to 500 records with subprojects excluded. If there are more, a note says the history was truncated.
     - For a subproject: RePORTER cannot filter by `subproject_id`[^api-notes], so the server pages through all subproject records of the core (500 per request, up to 5,000 rows) and keeps those with the same `subproject_id`. If the cap is hit, a note says older fiscal years may be missing.
3. **Subprojects** (`include_subprojects`). Fetches up to 500 subprojects of the core number for the same fiscal year, sorted by `subproject_id`. If the record is itself a subproject, this step is skipped and a note says so.
4. **Publications** (`include_publications`). Queries the publications endpoint for the core project number, sorted by PMID descending, then enriches the results from PubMed ESummary. iCite metrics are not fetched here; use `get_publications` for those. If there are more links than `publication_limit`, a note points to `get_publications`.

## Output

| Field | Contents |
|---|---|
| `project` | Detail record for the most recent fiscal year |
| `fiscal_year_history[]` | `fiscal_year`, `project_num`, `appl_id`, `award_amount`, `budget_start`, `budget_end`, `is_active`, newest first |
| `subprojects` | Only with `include_subprojects`: `{count, items[]}`. `count` is RePORTER's total; `items` are summary records. |
| `publications` | Only with `include_publications`: `{total, returned, items[], note?}`. `total` is the number of link rows for the core project. `returned` is the number of unique publications in `items` (same item shape as `get_publications`). `note` holds any PubMed error. |
| `notes[]` | Notes about which record is shown, truncation and skipped steps |

## Examples

```json
{ "project_number": "R33MH125126" }
```

```json
{ "appl_id": 10767853, "include_subprojects": true, "include_publications": true, "publication_limit": 50 }
```

[^tool-source]: src/tools/get-project.js (lookup, history, subprojects)
[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
