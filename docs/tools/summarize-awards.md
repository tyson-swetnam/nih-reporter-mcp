---
type: MCP Tool
title: "summarize_awards"
description: "Aggregate funding statistics for a project search: totals, mean and median award, unique counts and breakdowns by up to five dimensions."
resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/summarize-awards.js
tags: [tools, funding, aggregation]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: tool-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/summarize-awards.js
    title: "src/tools/summarize-awards.js (input schema, aggregation)"
  - id: paging-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/paging.js
    title: "src/api/paging.js (multi-page scans sorted by appl_id)"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

Aggregate funding statistics for a project search: totals, mean and median award, unique counts, and breakdowns by up to five dimensions.

## Input

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `criteria` | object (**required**) | | Same [criteria](project-criteria.md) as `search_awards` |
| `group_by` | array of dimension names | `["fiscal_year", "admin_ic"]` | 1 to 5 of: `fiscal_year`, `admin_ic`, `organization`, `org_state`, `org_country`, `activity_code`, `funding_mechanism`, `organization_type`, `contact_pi` |
| `top_n` | int | 15 | 1 to 100. Groups returned per dimension, by funding. `fiscal_year` always returns every year. |
| `max_records` | int | 2000 | 1 to 10,000. Most project-year records to analyze. |

## Behavior

- **Subprojects are excluded by default.** Their amounts are already part of the parent award, so including them would double-count.[^api-notes] Unless you set `exclude_subprojects` yourself (`false` includes them) or set `sub_project_only`, the server adds `exclude_subprojects: true` and says so in `meta.note`.
- It fetches pages of 500 records sorted by `appl_id` descending (newest applications first; a unique key, so pages never overlap), using a small `include_fields` list. Any record returned twice is counted once.[^paging-source] It stops at `max_records` or at the end of the matches. At 1 request per second, 10,000 records means 20 requests, so at least 20 seconds.
- If the client sends a `progressToken`, the server sends `notifications/progress` after each page.
- When more records match than were analyzed, `complete` is `false`, the figures cover only the newest records (by application ID), and `meta.note` says so. For complete totals, narrow the criteria (for example, one fiscal year per call) or raise `max_records`.
- A record with no `award_amount` (VA records, for example) counts in `records_without_amount` and adds 0 to the sums.[^tool-source]

## Output

| Field | Contents |
|---|---|
| `meta` | `matching_records`, `analyzed_records`, `complete`, `requests_made`, `note?` |
| `request` | The `criteria` sent to RePORTER, including the added `exclude_subprojects` |
| `totals` | `project_records`, `unique_core_projects`, `unique_organizations`, `unique_pis` (every PI on the analyzed records), `total_award_amount`, `mean_award_amount` (rounded to whole dollars, or null), `median_award_amount` (null when no amounts), `records_without_amount` |
| `groups` | An object keyed by dimension. Each value is an array of `{key, label, project_count, total_award_amount, share_of_funding}`. |

About `groups`:
- `share_of_funding` is a fraction of `total_award_amount`, rounded to 4 decimal places.
- `fiscal_year` groups are sorted by year, ascending. Every other dimension is sorted by funding, descending, and cut to `top_n`.
- A record with no value for a dimension is grouped under the key `"(unknown)"`.

What `key` and `label` hold for each dimension:

| Dimension | `key` | `label` |
|---|---|---|
| `fiscal_year` | Year as a string | null |
| `admin_ic` | IC abbreviation | IC full name |
| `organization` | Organization name | `"City, ST"` |
| `org_state`, `org_country`, `activity_code`, `organization_type` | The value | null |
| `funding_mechanism` | Mechanism code (e.g. `RP`) | Mechanism description |
| `contact_pi` | Contact PI profile ID (or the first PI's, if none is flagged) | PI name |

## Examples

One institution's funding in one year:

```json
{
  "criteria": { "org_names_exact_match": ["UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR"], "fiscal_years": [2024] },
  "group_by": ["admin_ic", "activity_code", "contact_pi"],
  "top_n": 10
}
```

A topic's funding trend:

```json
{
  "criteria": { "text_search": { "query": "\"wildfire smoke\"" }, "fiscal_years": [2020, 2021, 2022, 2023, 2024] },
  "group_by": ["fiscal_year", "admin_ic", "organization"],
  "max_records": 5000
}
```

[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
[^paging-source]: src/api/paging.js (multi-page scans sorted by appl_id)
[^tool-source]: src/tools/summarize-awards.js (input schema, aggregation)
