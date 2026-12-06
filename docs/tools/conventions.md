---
type: Reference
title: "Conventions shared by all tools"
description: "Annotations, result format, strict inputs, errors, retries, project record shapes and pagination common to every tool."
tags: [tools, errors, pagination, output]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-06T19:13:46Z" }
sources:
  - id: errors-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/utils/errors.js
    title: "src/utils/errors.js (error codes and tool error results)"
  - id: http-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/http.js
    title: "src/api/http.js (timeouts, retries and error mapping)"
  - id: transformers-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/transformers.js
    title: "src/api/transformers.js (summary and detail record shapes)"
  - id: common-schemas
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/schemas/common.js
    title: "src/schemas/common.js (pagination and toolResult)"
  - id: enrichment-clients
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/pubmed-client.js
    title: "src/api/pubmed-client.js and icite-client.js (retry counts)"
  - id: reporter-client
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/reporter-client.js
    title: "src/api/reporter-client.js (result windows)"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

- **Annotations.** Every tool is marked `readOnlyHint: true`, `idempotentHint: true` and `openWorldHint: true`.
- **Results.** A successful call returns `structuredContent`, which is checked against the tool's `outputSchema`. The same object is also sent as pretty-printed JSON in a text content block, for clients that ignore `structuredContent`.
- **Strict inputs.** Every input object rejects keys it doesn't know, and every array must have at least one item. NIH RePORTER silently ignores unknown keys and empty arrays and then returns the whole database, so the server refuses them instead.[^api-notes]
- **`request` echo.** Most tools return a `request` field holding the exact `criteria` object sent to RePORTER, after the server's translations (uppercasing, name splitting, date and amount fixes). Check it when a result looks wrong.
- **Rate limit and cache.** All RePORTER calls share one limiter, 1 request per second by default. Responses are cached in memory for 1 hour by default. See [MCP client configuration](../guides/client-configuration.md#environment-variables).

## Errors

Errors come back as a normal tool result with `isError: true`, so the model can read them and fix its request. There are two forms:

1. **Schema validation failures** (detected by the MCP SDK before the handler runs) are plain text:
   `MCP error -32602: Input validation error: Invalid arguments for tool search_awards: ...`
2. **Everything else** is JSON:

   ```json
   { "error": { "code": "INVALID_PARAMS", "message": "...", "status": 400, "retryable": false, "details": { } } }
   ```

   `INTERNAL_ERROR` payloads carry only `code` and `message`.[^errors-source]

| `code` | Meaning |
|---|---|
| `INVALID_PARAMS` | The request was rejected: HTTP 4xx (other than 404 and 429) from an API, or an unrecognizable `get_publications` project number. (An `offset + limit` past the result window is caught earlier, by schema validation.) |
| `NOT_FOUND` | No project for the given number or appl_id, or HTTP 404 |
| `API_ERROR` | HTTP 5xx, an unexpected RePORTER response shape, or a cancelled request. PubMed and iCite failures never fail the call; they are reported in `meta.enrichment_error` (or `publications.note` in `get_project`). |
| `RATE_LIMIT` | HTTP 429 that was still failing after the retries |
| `TIMEOUT` | No response within the timeout, after retries |
| `NETWORK_ERROR` | DNS or connection failure, after retries |
| `INTERNAL_ERROR` | Unexpected exception in the server |

`status` appears only when an HTTP status is known. `details` appears only when there is extra context.

Retries: 429, 502, 503 and 504 responses, timeouts and network errors are retried with exponential backoff starting at 1 s. The server honors `Retry-After`, capped at 30 s. RePORTER requests are retried 3 times by default (`NIH_API_MAX_RETRIES`); PubMed and iCite requests 2 times.[^enrichment-clients] HTTP 500 is never retried, because RePORTER returns 500 for requests that will always fail, such as an unsupported sort field.[^http-source]

## Project record shapes

`search_awards`, `get_project` and `search_pis` return projects in two shapes.

**Summary** (the default for `search_awards`, and used for subprojects and `search_pis` projects):

| Field | Type | Notes |
|---|---|---|
| `appl_id` | int \| null | Application ID; identifies one fiscal-year record |
| `project_num` | string \| null | Full number, e.g. `5R33MH125126-04` |
| `core_project_num` | string \| null | Shared by all years, e.g. `R33MH125126` |
| `subproject_id` | string \| null | Set only on subprojects of multi-project awards |
| `title` | string \| null | |
| `fiscal_year` | int \| null | |
| `award_amount` | number \| null | USD for this fiscal year; null for VA records |
| `activity_code` | string \| null | e.g. `R01` |
| `agency_ic_admin` | string \| null | Administering IC abbreviation, e.g. `NIMH` |
| `contact_pi` | string \| null | Contact PI's name, or the first PI if none is flagged |
| `pi_names` | string[] | All PIs |
| `organization`, `org_city`, `org_state`, `org_country` | string \| null | |
| `project_start_date`, `project_end_date` | string \| null | `YYYY-MM-DD` |
| `is_active` | boolean \| null | |
| `reporter_url` | string \| null | `https://reporter.nih.gov/project-details/<appl_id>` |

**Detail** (`search_awards` with `detail: "full"`, and `get_project.project`) has every summary field, plus these:

| Field | Contents |
|---|---|
| `abstract`, `public_health_relevance` | Free text, or null |
| `principal_investigators[]` | `name`, `first_name`, `middle_name`, `last_name`, `profile_id`, `is_contact_pi`, `title` |
| `program_officers[]` | `name`, `first_name`, `last_name` |
| `organization_detail` | `name`, `city`, `state`, `country`, `zipcode`, `department_type`, `organization_type`, `uei`, `duns`, `ipf_code` |
| `funding` | `award_amount`, `direct_cost`, `indirect_cost`, `funding_mechanism`, `mechanism_code`, `cfda_code`, `arra_funded` (bool \| null), `covid_response[]`, `ic_fundings[]` (`fiscal_year`, `ic`, `ic_name`, `total_cost`, `direct_cost`, `indirect_cost`) |
| `agency` | `code`, `admin_ic`, `admin_ic_name` |
| `award` | `application_type`, `activity_code`, `ic_code`, `serial_num`, `support_year`, `suffix`, `opportunity_number`, `award_notice_date`, `budget_start`, `budget_end`, `is_new`, `multiyear_award` (bool \| null) |
| `study_section` | `{code, name}` or null |
| `congressional_district` | e.g. `NM-01`, or null |
| `geo` | `{lat, lon}` or null |
| `terms`, `preferred_terms`, `spending_categories` | string[] |
| `spending_category_ids` | int[] (RCDC IDs) |
| `date_added` | `YYYY-MM-DD` |

Missing values are always `null` (or `[]` for lists), so the shape stays stable.[^transformers-source]

## Pagination

`search_awards` and `get_publications` take an optional `pagination` object:

| Field | Type | Default | Constraints |
|---|---|---|---|
| `offset` | int | 0 | ≥ 0. Projects: ≤ 14,999. Publications: ≤ 9,999 |
| `limit` | int | 25 | 1 to 500 |

`offset + limit` cannot exceed the result window: **15,000** for projects and **10,000** for publication link rows. RePORTER can't page past that, so narrow the criteria instead (for example, one fiscal year at a time).[^common-schemas][^reporter-client]

Page metadata returned in `meta`:

| Field | Meaning |
|---|---|
| `total` | Total matches reported by RePORTER |
| `offset`, `limit` | Echo of the request |
| `returned` | Records on this page (link rows, for publications) |
| `has_more` | `offset + returned < total` |
| `next_offset` | Offset for the next page, or `null` when there are no more matches or the next page would be past the window |
| `note` | Present only when `total` is larger than the window |

[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
[^errors-source]: src/utils/errors.js (error codes and tool error results)
[^enrichment-clients]: src/api/pubmed-client.js and icite-client.js (retry counts)
[^http-source]: src/api/http.js (timeouts, retries and error mapping)
[^transformers-source]: src/api/transformers.js (summary and detail record shapes)
[^common-schemas]: src/schemas/common.js (pagination and toolResult)
[^reporter-client]: src/api/reporter-client.js (result windows)
