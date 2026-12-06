---
type: MCP Tool
title: "search_awards"
description: "Search NIH RePORTER for funded research projects; each result is one project-year record."
resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/search-awards.js
tags: [tools, search, projects]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: tool-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/search-awards.js
    title: "src/tools/search-awards.js (input schema and handler)"
  - id: criteria-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/schemas/criteria.js
    title: "src/schemas/criteria.js (sort whitelist)"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

Search NIH RePORTER for funded research projects. Each result is **one project-year** (one fiscal-year record).[^tool-source]

## Input

| Parameter | Type | Default | Description |
|---|---|---|---|
| `criteria` | object (**required**) | | [Project search criteria](project-criteria.md) |
| `pagination` | object | `{offset: 0, limit: 25}` | See [Pagination](conventions.md#pagination). Window: 15,000. |
| `sort` | object | none | `{field, order}`. See below. |
| `sort.field` | enum | required in `sort` | One of the sort names below |
| `sort.order` | `"asc"` \| `"desc"` | `"desc"` | |
| `detail` | `"summary"` \| `"full"` | `"summary"` | `summary`: compact records. `full`: [detail records](conventions.md#project-record-shapes) with abstracts, all PIs, program officers, costs, terms and study section. |

**Sort names.** Only fields that were checked to sort correctly are allowed;[^criteria-source] most other RePORTER sort fields return HTTP 500.[^api-notes]

| `sort.field` | RePORTER field | `sort.field` | RePORTER field |
|---|---|---|---|
| `fiscal_year` | fiscal_year | `core_project_num` | core_project_num |
| `award_amount` | award_amount | `activity_code` | activity_code |
| `direct_cost_amt` | direct_cost_amt | `funding_mechanism` | mechanism_code_dc |
| `indirect_cost_amt` | indirect_cost_amt | `admin_ic` | agency_ic_admin.abbreviation |
| `project_start_date` | project_start_date | `contact_pi_name` | contact_pi_name |
| `project_end_date` | project_end_date | `pi_last_name` | principal_investigators.last_name |
| `award_notice_date` | award_notice_date | `org_name` | org_name |
| `budget_start` | budget_start | `org_state` | organization.org_state |
| `budget_end` | budget_end | `cong_dist` | cong_dist |
| `date_added` | date_added | `is_active` | is_active |
| `appl_id` | appl_id | | |

Sorting by `project_num` or `project_title` is not possible; the API returns HTTP 500 for them.

## Behavior

- Makes one `POST /v2/projects/search` request.
- With `detail: "summary"`, the request sets `include_fields` to the 16 PascalCase fields needed for a summary, which keeps responses small. With `"full"`, every field is requested.
- With a `text_search` and no `sort`, results are ranked by relevance (`meta.sorted_by_relevance: true`). An explicit `sort` overrides relevance.
- Without a `sort` or text search, results are sorted by `appl_id` descending (newest applications first; `meta.sort` is `"appl_id desc (default)"`). RePORTER's own default order is unspecified and can change between requests, so offset pages could overlap or skip records.[^tool-source]
- Subprojects are included unless you set `exclude_subprojects`.

## Output

| Field | Contents |
|---|---|
| `meta` | [Page metadata](conventions.md#pagination), plus `sort` (`"<field> <order>"` or null), `sorted_by_relevance` (bool) and `reporter_search_url` (`https://reporter.nih.gov/search/<search_id>/projects` or null) |
| `request` | The `criteria` object sent to RePORTER |
| `results` | Summary or detail project records |

## Examples

R01 awards in New Mexico in FY2024, largest first:

```json
{
  "criteria": { "org_states": ["NM"], "fiscal_years": [2024], "activity_codes": ["R01"] },
  "sort": { "field": "award_amount", "order": "desc" },
  "pagination": { "limit": 10 }
}
```

An exact phrase in titles or abstracts, funded by NIMH as the administering or a funding IC, with abstracts included:

```json
{
  "criteria": {
    "text_search": { "query": "\"electroconvulsive therapy\"", "fields": ["projecttitle", "abstracttext"] },
    "agencies": ["NIMH"],
    "agency_match": "admin_or_funding",
    "project_start_date": { "from_date": "2020-01-01" }
  },
  "detail": "full"
}
```

[^tool-source]: src/tools/search-awards.js (input schema and handler)
[^criteria-source]: src/schemas/criteria.js (sort whitelist)
[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
