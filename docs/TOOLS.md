# Tool, resource and prompt reference

This page documents nih-reporter-mcp v2.0.0. It is written against the zod schemas in `src/schemas/` and the handlers in `src/tools/`; if this page and the code ever disagree, the code is right.

| Tool | What it does | RePORTER requests per call |
|---|---|---|
| [`search_awards`](#search_awards) | Search projects (one record per fiscal year) | 1 |
| [`summarize_awards`](#summarize_awards) | Funding totals and breakdowns for a search | 1 per 500 records analyzed |
| [`get_project`](#get_project) | One project's full record, fiscal-year history, subprojects, publications | 1 to 5 |
| [`search_pis`](#search_pis) | Find investigators and summarize their portfolios | 1 per 500 records scanned |
| [`get_publications`](#get_publications) | PubMed publications linked to projects | 1 or 2, plus PubMed and iCite |

Also available: two [resources](#resources) and three [prompts](#prompts).

## Conventions shared by all tools

- **Annotations.** Every tool is marked `readOnlyHint: true`, `idempotentHint: true` and `openWorldHint: true`.
- **Results.** A successful call returns `structuredContent`, which is checked against the tool's `outputSchema`. The same object is also sent as pretty-printed JSON in a text content block, for clients that ignore `structuredContent`.
- **Strict inputs.** Every input object rejects keys it doesn't know, and every array must have at least one item. NIH RePORTER silently ignores unknown keys and empty arrays and then returns the whole database, so the server refuses them instead.
- **`request` echo.** Most tools return a `request` field holding the exact `criteria` object sent to RePORTER, after the server's translations (uppercasing, name splitting, date and amount fixes). Check it when a result looks wrong.
- **Rate limit and cache.** All RePORTER calls share one limiter, 1 request per second by default. Responses are cached in memory for 1 hour by default. See [MCP_CLIENT_CONFIG.md](MCP_CLIENT_CONFIG.md#environment-variables).

### Errors

Errors come back as a normal tool result with `isError: true`, so the model can read them and fix its request. There are two forms:

1. **Schema validation failures** (detected by the MCP SDK before the handler runs) are plain text:
   `MCP error -32602: Input validation error: Invalid arguments for tool search_awards: ...`
2. **Everything else** is JSON:

   ```json
   { "error": { "code": "INVALID_PARAMS", "message": "...", "status": 400, "retryable": false, "details": { } } }
   ```

   `INTERNAL_ERROR` payloads carry only `code` and `message`.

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

Retries: 429, 502, 503 and 504 responses, timeouts and network errors are retried with exponential backoff starting at 1 s. The server honors `Retry-After`, capped at 30 s. RePORTER requests are retried 3 times by default (`NIH_API_MAX_RETRIES`); PubMed and iCite requests 2 times. HTTP 500 is never retried, because RePORTER returns 500 for requests that will always fail, such as an unsupported sort field.

### Project record shapes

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

Missing values are always `null` (or `[]` for lists), so the shape stays stable.

### Pagination

`search_awards` and `get_publications` take an optional `pagination` object:

| Field | Type | Default | Constraints |
|---|---|---|---|
| `offset` | int | 0 | ≥ 0. Projects: ≤ 14,999. Publications: ≤ 9,999 |
| `limit` | int | 25 | 1 to 500 |

`offset + limit` cannot exceed the result window: **15,000** for projects and **10,000** for publication link rows. RePORTER can't page past that, so narrow the criteria instead (for example, one fiscal year at a time).

Page metadata returned in `meta`:

| Field | Meaning |
|---|---|
| `total` | Total matches reported by RePORTER |
| `offset`, `limit` | Echo of the request |
| `returned` | Records on this page (link rows, for publications) |
| `has_more` | `offset + returned < total` |
| `next_offset` | Offset for the next page, or `null` when there are no more matches or the next page would be past the window |
| `note` | Present only when `total` is larger than the window |

---

## Project search criteria

`search_awards` and `summarize_awards` take the same `criteria` object. All filters you give are combined with **AND**. Multiple values inside one filter are combined with **OR**.

**Object-level rules:**
- At least one criterion must have a value other than `false`. `agency_match` doesn't count on its own. An empty search would return all ~3 million projects.
- `exclude_subprojects` and `sub_project_only` cannot both be `true`.
- `agency_match` requires `agencies`.
- For boolean flags, only `true` is sent to the API. `false` means "don't filter".

String lists (`org_names`, `org_cities` and so on) hold 1 to 100 non-empty strings, trimmed.

### Text and people

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `text_search` | object | see below | Full-text search over title, abstract and terms. Whole words only: no stemming, no wildcards. |
| `text_search.query` | string | 1 to 1000 chars | Words to search. `"double quotes"` give an exact phrase in every mode. With `operator: "advanced"`, `AND`, `OR`, `NOT` and parentheses work. |
| `text_search.operator` | `"and"` \| `"or"` \| `"advanced"` | default `"and"` | `and`: all words. `or`: any word. `advanced`: a boolean expression; plain words are ORed. |
| `text_search.fields` | array of `"projecttitle"` \| `"abstracttext"` \| `"terms"` | ≥ 1 item; optional | Fields to search, ORed across fields. Leave it out to search all three. |
| `pi_names` | array of string \| name object | 1 to 50 | PI names, ORed. See [Name matching](#name-matching). |
| `pi_profile_ids` | int[] | 1 to 100, positive | NIH PI profile IDs (exact). |
| `po_names` | array of string \| name object | 1 to 50 | Program officer names; same rules as `pi_names`. |
| `multi_pi_only` | boolean | | `true`: only projects with more than one PI. |

#### Name matching

- A **string** is one of `"First Last"`, `"Last, First [Middle]"` or a single name.
  - With a comma, it is split into `last_name`, `first_name` and `middle_name`.
  - Without a comma, it is sent as `any_name`, which means every word must appear somewhere in the first, middle or last name.
- A **name object** is `{any_name?, first_name?, middle_name?, last_name?}` and needs at least one of `any_name`, `first_name` or `last_name`.
- All matching is a case-insensitive **substring** match on each word. `"Abbo"` matches both "Abbott" and "Benhabbour".

### Organizations and location

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `org_names` | string[] | 1 to 100 | Every word must appear in the name (case-insensitive, any order). `"NEW MEXICO"` also matches NEW MEXICO STATE UNIVERSITY; `"NEW MEXICO HEALTH"` also matches NEW MEXICO STATE DEPARTMENT OF HEALTH. |
| `org_names_exact_match` | string[] | 1 to 100 | **Exact** name, case-insensitive, e.g. `"UNIVERSITY OF NEW MEXICO"`. |
| `org_cities` | string[] | 1 to 100 | Case-insensitive **prefix** match. |
| `org_states` | string[] | 1 to 60; 2 letters | US state or territory postal codes. Uppercased for you (the API is case-sensitive). |
| `org_countries` | string[] | 1 to 100 | Full country names, e.g. `"UNITED STATES"`, `"CANADA"`. `"US"` matches nothing. |
| `cong_dists` | string[] | 1 to 100; `XX-NN` | Congressional districts, e.g. `"NM-01"`. Uppercased for you. |
| `dept_types` | string[] | 1 to 100 | Department type, exact and case-insensitive, e.g. `"PSYCHIATRY"`. |
| `organization_type` | string[] | 1 to 100 | Organization type name, exact and case-insensitive, e.g. `"SCHOOLS OF MEDICINE"`, `"Domestic For-Profits"`. |

### Time

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `fiscal_years` | int[] | 1 to 50; each 1985 to 2100 | Fiscal years. |
| `include_active_projects` | boolean | | `true`: **also** include currently active projects from other fiscal years. With `fiscal_years` this widens the results (a union). On its own it returns only active projects. |
| `project_start_date` | date range | | Project start date. |
| `project_end_date` | date range | | Project end date. |
| `award_notice_date` | date range | | Award notice date. |
| `date_added` | date range | | Date the record was added to RePORTER. |
| `newly_added_projects_only` | boolean | | `true`: only projects from the most recent weekly data load. |

A **date range** is `{from_date?, to_date?}`. Dates are `YYYY-MM-DD`; give at least one, and `from_date` must be on or before `to_date`. Both ends are inclusive. The server sends `to_date` as `<date>T23:59:59`, because the API otherwise compares it as midnight at the start of that day and misses records stamped later in the day.

### Funding

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `agencies` | string[] | 1 to 50; each 2 to 20 chars, uppercased | IC or agency abbreviations: `"NCI"`, `"NIMH"`, `"NIGMS"`, `"OD"`, `"NIH"`, `"AHRQ"`, `"FDA"`, `"VA"`, `"ALLCDC"` (all of CDC; `"CDC"` matches almost nothing), `"NIOSH"`, `"HRSA"`, `"SAMHSA"`, `"ACF"`. IC codes such as `"MH"` match nothing. |
| `agency_match` | `"admin"` \| `"funding"` \| `"admin_or_funding"` | needs `agencies` | `admin` (the API default): administering IC. `funding`: any funding IC. `admin_or_funding`: either one. |
| `activity_codes` | string[] | 1 to 100; exactly 3 letters/digits, uppercased | e.g. `["R01", "R21", "U54", "K99"]`. No wildcards. |
| `award_types` | string[] | 1 or more of `"1"`–`"9"`, `"4C"`, `"4N"` | Application type: 1 new, 2 renewal, 3 supplement, 4 extension (`"4"` matches both 4C and 4N), 5 non-competing continuation, 6–9 changes of organization, grantee or IC. These must be **strings**. |
| `funding_mechanism` | string[] | 1 or more of the codes below | Funding mechanism codes. |
| `award_amount_range` | object | see below | Award amount in USD; give one bound or both. |
| `award_amount_range.min_amount` | int | 0 to 2,147,483,647 | Inclusive minimum. |
| `award_amount_range.max_amount` | int | 0 to 2,147,483,647 | Inclusive maximum; must be ≥ `min_amount`. |
| `opportunity_numbers` | string[] | 1 to 100 | Funding opportunity number, case-insensitive **substring**, e.g. `"RFA-MH-18-702"`, `"PAR-18"`. |
| `spending_categories.values` | int[] | 1 to 100; ≥ 0 | NIH RCDC spending category IDs. |
| `spending_categories.match_all` | boolean | default `false` | `true`: the project must have every category. `false`: any of them. |
| `covid_response` | string[] | 1 or more of the codes below | COVID-19 funding source (exact, case-sensitive codes). |
| `multi_year_award_only` | boolean | | `true`: only multi-year funded awards. Sent to the API as `multi_year_award_flag`. |

If you give only one amount bound, the server fills in the other (0 or 2,147,483,647), because the API silently ignores a one-sided range.

**`funding_mechanism` codes:**

| Code | Meaning |
|---|---|
| `RP` | Non-SBIR/STTR research projects |
| `SB` | SBIR/STTR small business awards |
| `RC` | Research centers |
| `OR` | Other research-related |
| `TR` | Training, individual |
| `TI` | Training, institutional |
| `CO` | Construction grants |
| `NSRDC` | R&D contracts (non-SBIR/STTR) |
| `SRDC` | SBIR/STTR R&D contracts |
| `IAA` | Interagency agreements |
| `IM` | Intramural research |
| `Other` | Other / unknown mechanisms |

**`covid_response` codes:**

| Code | Meaning |
|---|---|
| `All` | Any COVID-19 related funding |
| `Reg-CV` | Regular appropriations, COVID-19 research |
| `CV` | Coronavirus Preparedness and Response Supplemental Appropriations Act, 2020 |
| `C3` | CARES Act |
| `C4` | Paycheck Protection Program and Health Care Enhancement Act |
| `C5` | Coronavirus Response and Relief Supplemental Appropriations Act, 2021 |
| `C6` | American Rescue Plan Act of 2021 |

### Identifiers and subprojects

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `project_nums` | string[] | 1 to 500; ≥ 3 chars; no leading `*` | Full (`"5R01GM123456-06"`) or core (`"R01GM123456"`) numbers. Case-insensitive. A trailing `*` wildcard works (`"R01GM1234*"`). A core number also matches the award's subprojects. |
| `appl_ids` | int[] | 1 to 500; positive | Application IDs (exact). |
| `exclude_subprojects` | boolean | | `true`: leave out subprojects of multi-project awards (P01, P30, U54, ...). |
| `sub_project_only` | boolean | | `true`: return only subprojects. |

---

## search_awards

Search NIH RePORTER for funded research projects. Each result is **one project-year** (one fiscal-year record).

### Input

| Parameter | Type | Default | Description |
|---|---|---|---|
| `criteria` | object (**required**) | | [Project search criteria](#project-search-criteria) |
| `pagination` | object | `{offset: 0, limit: 25}` | See [Pagination](#pagination). Window: 15,000. |
| `sort` | object | none | `{field, order}`. See below. |
| `sort.field` | enum | required in `sort` | One of the sort names below |
| `sort.order` | `"asc"` \| `"desc"` | `"desc"` | |
| `detail` | `"summary"` \| `"full"` | `"summary"` | `summary`: compact records. `full`: [detail records](#project-record-shapes) with abstracts, all PIs, program officers, costs, terms and study section. |

**Sort names.** Only fields that were checked to sort correctly are allowed; most other RePORTER sort fields return HTTP 500.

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

### Behavior

- Makes one `POST /v2/projects/search` request.
- With `detail: "summary"`, the request sets `include_fields` to the 16 PascalCase fields needed for a summary, which keeps responses small. With `"full"`, every field is requested.
- With a `text_search` and no `sort`, results are ranked by relevance (`meta.sorted_by_relevance: true`). An explicit `sort` overrides relevance.
- Without a `sort` or text search, results are sorted by `appl_id` descending (newest applications first; `meta.sort` is `"appl_id desc (default)"`). RePORTER's own default order is unspecified and can change between requests, so offset pages could overlap or skip records.
- Subprojects are included unless you set `exclude_subprojects`.

### Output

| Field | Contents |
|---|---|
| `meta` | [Page metadata](#pagination), plus `sort` (`"<field> <order>"` or null), `sorted_by_relevance` (bool) and `reporter_search_url` (`https://reporter.nih.gov/search/<search_id>/projects` or null) |
| `request` | The `criteria` object sent to RePORTER |
| `results` | Summary or detail project records |

### Examples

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

---

## summarize_awards

Aggregate funding statistics for a project search: totals, mean and median award, unique counts, and breakdowns by up to five dimensions.

### Input

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `criteria` | object (**required**) | | Same [criteria](#project-search-criteria) as `search_awards` |
| `group_by` | array of dimension names | `["fiscal_year", "admin_ic"]` | 1 to 5 of: `fiscal_year`, `admin_ic`, `organization`, `org_state`, `org_country`, `activity_code`, `funding_mechanism`, `organization_type`, `contact_pi` |
| `top_n` | int | 15 | 1 to 100. Groups returned per dimension, by funding. `fiscal_year` always returns every year. |
| `max_records` | int | 2000 | 1 to 10,000. Most project-year records to analyze. |

### Behavior

- **Subprojects are excluded by default.** Their amounts are already part of the parent award, so including them would double-count. Unless you set `exclude_subprojects` yourself (`false` includes them) or set `sub_project_only`, the server adds `exclude_subprojects: true` and says so in `meta.note`.
- It fetches pages of 500 records sorted by `appl_id` descending (newest applications first; a unique key, so pages never overlap), using a small `include_fields` list. Any record returned twice is counted once. It stops at `max_records` or at the end of the matches. At 1 request per second, 10,000 records means 20 requests, so at least 20 seconds.
- If the client sends a `progressToken`, the server sends `notifications/progress` after each page.
- When more records match than were analyzed, `complete` is `false`, the figures cover only the newest records (by application ID), and `meta.note` says so. For complete totals, narrow the criteria (for example, one fiscal year per call) or raise `max_records`.
- A record with no `award_amount` (VA records, for example) counts in `records_without_amount` and adds 0 to the sums.

### Output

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

### Examples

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

---

## get_project

Full details for one project: the most recent fiscal-year record, the funding history across fiscal years, and optionally subprojects and linked publications.

### Input

Give **exactly one** of `project_number` or `appl_id`.

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `project_number` | string | | ≥ 3 chars; no `*` wildcards. Full (`"5R01GM123456-06"`) or core (`"R01GM123456"`) number. For wildcards, use `search_awards` with `project_nums`. |
| `appl_id` | int | | Positive. Identifies one fiscal-year record. |
| `include_subprojects` | boolean | `false` | List the subprojects of a multi-project award for the same fiscal year. |
| `include_publications` | boolean | `false` | Add publications linked to the core project, enriched from PubMed. |
| `publication_limit` | int | 25 | 1 to 500. Most link rows to fetch, most recent PMIDs first. |

### Behavior

Requests are made in this order:

1. **Primary record.**
   - By `project_number`: searches `project_nums` with `exclude_subprojects: true`, up to 100 records sorted by fiscal year descending. If nothing matches (the number may identify only subprojects), it searches again without `exclude_subprojects`.
   - By `appl_id`: searches `appl_ids`.
   - Nothing found returns a `NOT_FOUND` error.
   - The most recent fiscal year becomes `project`, a detail record. If a number matched several fiscal-year records, a note says which year is shown.
2. **Fiscal-year history.**
   - When the query was the core number itself, the records from step 1 are the history, unless more records matched than step 1 returned; then the full history request below is made.
   - Otherwise (a full number or `appl_id`), more requests fetch the core number's records:
     - For a parent award: one request for up to 500 records with subprojects excluded. If there are more, a note says the history was truncated.
     - For a subproject: RePORTER cannot filter by `subproject_id`, so the server pages through all subproject records of the core (500 per request, up to 5,000 rows) and keeps those with the same `subproject_id`. If the cap is hit, a note says older fiscal years may be missing.
3. **Subprojects** (`include_subprojects`). Fetches up to 500 subprojects of the core number for the same fiscal year, sorted by `subproject_id`. If the record is itself a subproject, this step is skipped and a note says so.
4. **Publications** (`include_publications`). Queries the publications endpoint for the core project number, sorted by PMID descending, then enriches the results from PubMed ESummary. iCite metrics are not fetched here; use `get_publications` for those. If there are more links than `publication_limit`, a note points to `get_publications`.

### Output

| Field | Contents |
|---|---|
| `project` | Detail record for the most recent fiscal year |
| `fiscal_year_history[]` | `fiscal_year`, `project_num`, `appl_id`, `award_amount`, `budget_start`, `budget_end`, `is_active`, newest first |
| `subprojects` | Only with `include_subprojects`: `{count, items[]}`. `count` is RePORTER's total; `items` are summary records. |
| `publications` | Only with `include_publications`: `{total, returned, items[], note?}`. `total` is the number of link rows for the core project. `returned` is the number of unique publications in `items` (same item shape as `get_publications`). `note` holds any PubMed error. |
| `notes[]` | Notes about which record is shown, truncation and skipped steps |

### Examples

```json
{ "project_number": "R33MH125126" }
```

```json
{ "appl_id": 10767853, "include_subprojects": true, "include_publications": true, "publication_limit": 50 }
```

---

## search_pis

Find principal investigators and summarize each one's funding portfolio. RePORTER has no investigator endpoint, so this tool searches projects by PI and groups the returned project-year records by PI profile ID.

### Input

Give at least one of `pi_name` or `pi_profile_id`. If you give both, both filters apply.

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `pi_name` | string | | 1 to 200 chars; must contain a letter or digit. `"First Last"`, `"Last, First"` or a last name. Only the first comma splits last from first name (`"Smith, John, Jr"` → last `Smith`, first `John`, middle `Jr`). Case-insensitive; each word is a substring match (see [Name matching](#name-matching)). |
| `pi_profile_id` | int | | Positive. NIH PI profile ID (exact). |
| `organization` | string | | Organization name; every word must appear (sent as `org_names`). |
| `org_states` | string[] | | ≥ 1 item; 2-letter codes, uppercased. |
| `fiscal_years` | int[] | | 1 to 50; each 1985 to 2100. |
| `max_records` | int | 500 | 1 to 2000. Most project-year records to scan, 500 per request. Raise it for prolific investigators or common names. |
| `include_projects` | boolean | `false` | Add each investigator's projects: one summary record per core project, from the latest fiscal year (a parent award is preferred over a subproject from the same year). |

### Behavior

- It pages through matching project records, newest applications first (sorted by `appl_id`), 500 per request, until it reaches `max_records` or the end of the matches. Subprojects are included.
- From each record it keeps only the PIs who match the query. Co-PIs who don't match the name are not listed.
  - A `"Last, First"` query is checked against the last and first names.
  - Any other query requires every word to appear in the PI's name.
  - With `pi_profile_id`, only that profile is kept.
- PIs are grouped by `profile_id`, so different people with similar names stay separate. A PI with no profile ID is grouped by name.
- `total_award_amount` adds up the **full** `award_amount` of each record the PI is on. A multi-PI award counts in full for each PI. A subproject's amount is skipped if the same PI also holds the parent award for that core project and year.
- Investigators are sorted by `project_count`, then `total_award_amount`, both descending.
- When `complete` is `false`, the counts and totals cover only the scanned (most recent) records.

### Output

| Field | Contents |
|---|---|
| `meta` | `matching_project_records`, `scanned_project_records`, `complete`, `investigators` (count), `note?` |
| `request` | The `criteria` sent to RePORTER |
| `investigators[]` | `profile_id` (int \| null), `name`, `titles[]`, `organizations[]`, `fiscal_years[]` (ascending), `project_count` (project-year records), `core_projects[]`, `contact_pi_on` (records where they are contact PI), `total_award_amount`, `projects[]` (only with `include_projects`) |

### Examples

```json
{ "pi_name": "Abbott, Christopher", "org_states": ["NM"] }
```

```json
{ "pi_profile_id": 10603393, "include_projects": true, "max_records": 1000 }
```

---

## get_publications

PubMed publications that acknowledge NIH-funded projects. RePORTER's publication search only returns link rows `{coreproject, pmid, applid}` and **cannot search by keyword, year or author**. To find publications on a topic, find the projects with `search_awards` first, then pass their core numbers here.

### Input

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `criteria` | object (**required**) | | Give at least one of the four filters below. |
| `criteria.core_project_nums` | string[] | | 1 to 1000; ≥ 3 chars; uppercased. Core numbers, e.g. `"R01GM123456"`; a full number such as `"5R01GM123456-06"` is converted to its core. `*` wildcards work anywhere: `"R01GM1234*"`, `"*GM123456"`. |
| `criteria.project_nums` | string[] | | 1 to 1000; ≥ 3 chars. Full numbers such as `"5R01GM123456-06"`, converted to core numbers. A number that isn't recognizable returns `INVALID_PARAMS`; put wildcards and non-standard numbers in `core_project_nums`. |
| `criteria.appl_ids` | int[] | | 1 to 100; positive. Converted to core project numbers through one project search first. If none match, returns `NOT_FOUND`. |
| `criteria.pmids` | (int \| numeric string)[] | | 1 to 5000. PubMed IDs. Strings must be 1 to 9 digits. |
| `pagination` | object | `{offset: 0, limit: 25}` | See [Pagination](#pagination). Window: 10,000 link rows. |
| `sort_order` | `"desc"` \| `"asc"` | `"desc"` | Order by PMID. `desc` lists the newest publications first. |
| `enrich` | boolean | `true` | Add title, journal, authors, date, DOI and PMCID from PubMed. |
| `include_citation_metrics` | boolean | `false` | Add NIH iCite citation metrics. |

**How the filters combine:**
- `core_project_nums`, `project_nums` and `appl_ids` are merged into one list of core numbers, so they are ORed with each other.
- That list is ANDed with `pmids`. For example, `pmids` plus `core_project_nums` returns only those PMIDs that are linked to those projects.

### Behavior

1. If `appl_ids` were given, one project search finds their core numbers.
2. `POST /v2/publications/search`, always sorted by `pmid` for stable paging. The default RePORTER sort gives ties in random order.
3. Pagination counts **link rows**, not publications. One PMID funded by several matching projects appears as several rows, which are merged into one item. So a page can hold fewer items than `limit`; `meta.unique_pmids_in_page` gives the item count. When a page boundary cuts through a PMID's rows, one extra request fetches that PMID's remaining rows, so every item lists all of its matching projects (the PMID can then also appear at the edge of the neighbouring page).
4. With `enrich` (and PubMed enrichment enabled; see `NCBI_ENRICHMENT_ENABLED`), PubMed ESummary is called by POST in batches of 200 PMIDs. Summaries are cached per PMID. A PMID that PubMed can't find gets `title: null`.
5. With `include_citation_metrics`, iCite is called by GET in batches of 300 PMIDs, and the response is filtered to the requested PMIDs.
6. If PubMed or iCite fails, the publications are still returned. `meta.enrichment_error` explains what failed, and `meta.enriched` is `false` if PubMed failed.

Abstracts are not included. Use `has_abstract` and the `pubmed_url` to find them.

### Output

| Field | Contents |
|---|---|
| `meta` | [Page metadata](#pagination) (`returned` = link rows on the page), plus `unique_pmids_in_page`, `enriched` and `enrichment_error?` |
| `request` | The publication `criteria` sent to RePORTER, after conversion to core numbers |
| `publications[]` | One item per PMID; fields below |

| Item field | Source | Contents |
|---|---|---|
| `pmid` | RePORTER | int |
| `core_project_nums[]` | RePORTER | Matching core projects on this page that cite it |
| `appl_ids[]` | RePORTER | Latest application ID for each of those projects |
| `pubmed_url` | built | `https://pubmed.ncbi.nlm.nih.gov/<pmid>/` |
| `title`, `journal`, `journal_abbreviation`, `pub_date`, `pub_year`, `volume`, `issue`, `pages`, `authors[]`, `doi`, `pmcid`, `pub_types[]`, `has_abstract` | PubMed (with `enrich`) | `authors` lists only author-type entries, not collective names |
| `citation_metrics` | iCite (with `include_citation_metrics`) | `{citation_count, relative_citation_ratio, nih_percentile, expected_citations_per_year, is_research_article, is_clinical}`, or `null` if iCite has no record |

### Examples

```json
{ "criteria": { "core_project_nums": ["R01GM123456"] }, "include_citation_metrics": true }
```

```json
{ "criteria": { "project_nums": ["5R33MH125126-04"], "appl_ids": [10915463] }, "pagination": { "limit": 100 }, "enrich": false }
```

---

## Resources

| URI | Name | MIME type | Contents |
|---|---|---|---|
| `nih-reporter://guide/search` | `search-guide` | `text/markdown` | Key concepts (fiscal-year records, core numbers, subprojects), the matching rules for each filter, and the paging and rate limits |
| `nih-reporter://reference/codes` | `reference-codes` | `application/json` | `funding_mechanism`, `award_types` and `covid_response` code lists, the allowed `sort_fields`, plus `agencies_examples` and `common_activity_codes` with descriptions |

The server's `instructions` (sent when a client connects) summarize the tools and point to the search guide.

## Prompts

Each prompt returns one user message with step-by-step tool calls for the model to follow.

| Prompt | Arguments | Workflow |
|---|---|---|
| `investigator_portfolio` | `pi_name` (required), `organization` (optional) | `search_pis` to identify the profile, then `summarize_awards` by `pi_profile_ids` grouped by fiscal year, activity code and admin IC, then `get_project` with publications for the main projects |
| `institution_funding_overview` | `organization` (required; the name as it appears in RePORTER), `fiscal_year` (required, e.g. `"2024"`) | `summarize_awards` grouped by IC, activity code, organization and contact PI (checking that the word match pulled in only the intended organizations), then `search_awards` sorted by `award_amount` |
| `research_topic_landscape` | `topic` (required), `fiscal_years` (optional, comma-separated, e.g. `"2022,2023,2024"`) | `summarize_awards` with an `and` text search grouped by fiscal year, IC, organization and activity code, then `search_awards` for representative projects |

Prompt arguments are strings, as MCP requires.
