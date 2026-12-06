---
type: Reference
title: "NIH RePORTER, PubMed and iCite: API behavior notes"
description: "How the RePORTER, PubMed and iCite APIs actually behave, as observed in live probes, including the silent-failure traps the server guards against."
resource: https://api.reporter.nih.gov/
tags: [api, reporter, pubmed, icite, gotchas]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-06T19:13:46Z" }
sources:
  - id: projects-probe
    resource: /research/projects-endpoint-probe-2026-12.md
    title: "NIH RePORTER v2 /v2/projects/search: findings from live probing"
  - id: publications-probe
    resource: /research/publications-docs-enrichment-probe-2026-12.md
    title: "NIH RePORTER v2 research report: publications, official docs, NCBI and iCite enrichment"
  - id: swagger
    resource: /research/reporter-v2-swagger.json
    title: "RePORTER v2 OpenAPI spec, as fetched"
  - id: live-tests
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/tree/main/tests/live
    title: "Live test suite (tests/live), run against the real APIs"
---

This is a digest of the API behavior this server depends on, as observed in live probes on 2026-12-04. It is meant for maintainers changing the API layer and for users trying to understand surprising results. The full evidence, with request bodies and counts, is in:

- [docs/research/projects-endpoint-probe-2026-12.md](research/projects-endpoint-probe-2026-12.md): `/v2/projects/search`
- [docs/research/publications-docs-enrichment-probe-2026-12.md](research/publications-docs-enrichment-probe-2026-12.md): `/v2/publications/search`, official docs compared with live behavior, and PubMed and iCite enrichment
- [docs/research/reporter-v2-swagger.json](research/reporter-v2-swagger.json): the official OpenAPI spec, as fetched

The most important lesson: **the RePORTER API fails silently.** Many malformed criteria aren't rejected; they are ignored, and the API returns the whole database with HTTP 200.[^projects-probe] Most of the server's validation exists to prevent that.

## Endpoints

| Service | Endpoint | Used for |
|---|---|---|
| NIH RePORTER | `POST https://api.reporter.nih.gov/v2/projects/search` | Every project lookup, including "get by ID" |
| NIH RePORTER | `POST https://api.reporter.nih.gov/v2/publications/search` | Project-to-PMID link rows |
| NCBI E-utilities | `POST https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi` | Publication metadata |
| NIH iCite | `GET https://icite.od.nih.gov/api/pubs?pmids=...&fl=...` | Citation metrics |

- RePORTER has **only these two endpoints**. There is no GET-by-ID, so `get_project` searches on `project_nums` or `appl_ids`. GET on either endpoint returns 405.
- The swagger schema shows camelCase property names (`fiscalYears`), but the wire format is **snake_case**. camelCase keys are silently ignored. Don't generate a client from the OpenAPI property names.[^swagger]
- Key matching ignores letter case but not underscores: `FISCAL_YEARS` works, `FiscalYears` is ignored.
- The project search response looks like `{"meta": {search_id, total, offset, limit, sort_field, sort_order, sorted_by_relevance, properties: {URL}}, "results": [...]}`.

## Data model

- **One record = one fiscal year of one award.** `5R33MH125126-04` is a full project number; `R33MH125126` is the core number shared by all its years.
- **Subprojects.** Multi-project awards (P01, P30, P42, U54, ...) have subproject records with a non-null `subproject_id` (a string). Their amounts add up to the parent award.[^live-tests] `exclude_subprojects` and `sub_project_only` split a result set exactly in two (verified on FY2024: 72,478 + 11,063 = 83,541)[^projects-probe], so use `exclude_subprojects` for funding totals.
- **Field formats.**
  - Dates are ISO strings with no time zone (`2024-02-01T00:00:00`). `date_added` has a real time of day.
  - `terms` is `<a><b>...`. `pref_terms` is separated by `;`, and `spending_categories_desc` by `; `.
  - `contact_pi_name` is `"LAST, FIRST M"`. PI `full_name` can contain double spaces.
  - `arra_funded` and `multiyear_award_flag` are `"Y"`/`"N"` strings.
- **Nulls depend on the record type.**

  | Record type | Fields that are null |
  |---|---|
  | VA | `award_amount`, `agency_ic_fundings`, `spending_categories` |
  | Contracts | `award_type`, `project_num_split`, `opportunity_number`, `award_notice_date`, budget dates, `cfda_code`, `phr_text` |
  | Intramural | city, state, zip, DUNS, start and end dates, `geo_lat_lon`, `cong_dist` |

  The server normalizes every missing value to `null`.

## Project criteria: matching semantics

These were checked at record level. Multiple values within one criterion are ORed; different criteria are ANDed.

| Criterion | Matching | Case |
|---|---|---|
| `advanced_text_search` | Whole words, no stemming, no wildcards. Quoted phrases work with every operator. `search_field` takes a comma list that is ORed across fields. | Insensitive |
| `pi_names`, `po_names` | Each word is a **substring** (`Abbo` matches Benhabbour). `any_name` words are ANDed. A comma in `any_name` matches nothing. A trailing `*` changes nothing. | Insensitive |
| `pi_profile_ids`, `appl_ids` | Exact. Numeric strings are coerced. | — |
| `org_names` | Every word must appear, any order (`*` is harmless); "NEW MEXICO HEALTH" also matches "NEW MEXICO STATE DEPARTMENT OF HEALTH" | Insensitive |
| `org_names_exact_match`, `dept_types`, `organization_type` | Exact. `organization_type` also accepts codes, but codes are shared across names, so prefer names. | Insensitive |
| `org_cities` | **Prefix** (`ALBUQ` matches, `BUQUERQUE` doesn't) | Insensitive |
| `org_states` | Exact 2-letter code | **Sensitive** (`nm` returns 0) |
| `cong_dists` | Exact, `NM-01` format (`NM-1` and `NM01` return 0) | **Sensitive** |
| `org_countries` | Full name (`US` returns 0) | Insensitive |
| `agencies` | Fixed vocabulary of IC abbreviations and parent agencies. Matches the administering IC by default. `ALLCDC` is all of CDC; `CDC` matches 15 records ever. IC codes (`MH`) return 0. | Insensitive |
| `activity_codes` | Exactly 3 characters, otherwise 400. No wildcard. | Insensitive |
| `award_types` | `"1"`–`"9"`, `"4C"`, `"4N"`. `"4"` matches both 4C and 4N. | — |
| `funding_mechanism` | The 12 codes partition FY2024 records exactly. `OT`, `UK` and `CP` return 400; use `Other`. | Insensitive |
| `opportunity_numbers` | Substring | Insensitive |
| `project_nums` | Full or core numbers. Trailing `*` works, leading `*` doesn't. A core number includes subprojects. | Insensitive |
| `covid_response` | Exact codes; a bad code returns 400 | **Sensitive** |
| `spending_categories` | `{values, match_all}`. `match_all` false means any. | — |
| Date ranges | Inclusive. `to_date` is compared as **midnight**. One-sided ranges work. | — |
| `award_amount_range` | Inclusive, but **both bounds are required** | — |
| `include_active_projects` | Alone, it filters to active projects. With other criteria, it **adds** active projects from other years (a union). | — |
| `multi_pi_only`, `exclude_subprojects`, `newly_added_projects_only`, `multi_year_award_flag` | `true` filters; `false` is a no-op | — |

Criteria the server doesn't expose: `project_num_split` and `full_study_sections` (both work), `foa` and `cooperative_agreement_codes` (aliases of `opportunity_numbers` and `activity_codes`), `outcomes_only` (filters, meaning unverified), `arra_type` (valid values unknown), `use_relevance` (no observable effect), and `publications_search` (ignored). Fields that look like filters but aren't criteria at all: `org_zipcodes`, `cfda_codes`, `org_fips`, `geo`, `arra_funded`.

## Silent-failure traps and how the server guards them

| Trap | What the API does | Server guard |
|---|---|---|
| Unknown or misspelled criteria key | Ignored; returns all ~3M projects (or 8.4M publication rows) | Every input object is zod `.strict()` |
| Empty array (`"fiscal_years": []`) | Ignored, meaning all values | Every array has `.min(1)` |
| Empty criteria `{}` | The whole database | `criteria` must have at least one criterion that isn't `false` |
| One-sided `award_amount_range` | Ignored | The missing bound is filled with 0 or 2,147,483,647 |
| `max_amount` above int32 | HTTP 500 | Schema maximum of 2,147,483,647 |
| `advanced_text_search` without `search_field` | Text search ignored | `search_field` is always sent (`all` unless `fields` is given) |
| Missing `operator` | Defaults to **OR** (the docs say AND) | The server defaults to `and` and always sends it |
| Empty `search_text` | Ignored | Query must be non-empty |
| `search_field: "phrtext"` | 400 | Not in the `fields` enum |
| `is_agency_admin: false` + `is_agency_funding: false` | Agency filter dropped | The `agency_match` enum maps to flag pairs and never sends both as false |
| Lowercase `org_states`, `cong_dists` | 0 results | Uppercased |
| Bad `covid_response` case, or `OT`/`UK` mechanism | 400 | Fixed enums |
| `"Last, First"` as `any_name` | 0 results | Converted to `last_name` / `first_name` / `middle_name` |
| `to_date` compared as midnight | Misses records later that day | `to_date` sent as `T23:59:59` |
| Activity code not 3 characters | 400 | Regex `^[A-Z0-9]{3}$` |
| `agencies: ["CDC"]` | 15 records | Documented in the schema text (`ALLCDC`); not enforced |
| Most `sort_field` values | HTTP 500 | Whitelist of 21 verified sort fields |
| Bad `include_fields` names | Silently dropped; `[]` returns empty objects | The server only sends its own verified PascalCase lists |
| `meta.properties.URL` | Malformed (`https:/reporter...`) | URL rebuilt from `search_id` |
| `search_id` together with `criteria` | `search_id` wins; `criteria` is ignored | `search_id` is never sent |
| Publications `core_project_nums` | **Case-sensitive**; full numbers return 0 | Uppercased; `project_nums` converted to core numbers |
| Publications `appl_ids` | Not a row filter; matches only the latest appl_id | Resolved to core numbers through project search |
| Publications text, year or PI filters | Ignored | Not exposed |
| iCite with an unparseable `pmids` value | Returns the first 1000 PMIDs in its database, HTTP 200 | PMIDs validated as 1–9 digits; response filtered to the requested set |
| ESummary errors | HTTP 200 with an `error` field | A missing `result.uids` list fails the batch; per-PMID errors are skipped |

## Sorting

**Project sort fields that work** (HTTP 200, and values ordered correctly in both directions):

- Numbers: `appl_id`, `award_amount`, `direct_cost_amt`, `indirect_cost_amt`, `total_cost`
- Codes: `subproject_id`, `project_serial_num`, `core_project_num`, `activity_code`, `award_type`, `mechanism_code_dc`, `agency_code`, `cfda_code`, `cong_dist`, `funding_mechanism`
- Dates: `project_start_date`, `project_end_date`, `award_notice_date`, `budget_start`, `budget_end`, `date_added`
- Other: `fiscal_year`, `is_active`, `multiyear_award_flag`, `contact_pi_name`, `org_name`
- Dotted paths: `principal_investigators.last_name`, `principal_investigators.full_name`, `program_officers.last_name`, `agency_ic_admin.abbreviation`, `organization.org_state`, `project_num_split.serial_num`

**HTTP 500:** `project_num`, `project_title`, `organization`, `organization.org_name`, `org_city`, `opportunity_number`, `terms`, `abstract_text`, `pi_name`, any `.keyword` variant, any unknown name, and others.

`spending_categories` returns 200 but doesn't actually sort.

The server exposes 21 of the working fields under friendlier names; see [search_awards](tools/search-awards.md).

- **Relevance.** A text search is relevance-ranked by default (`meta.sorted_by_relevance: true`). An explicit `sort_field` overrides it, even though `meta` still says `sorted_by_relevance: true`. That's why the server reports `sorted_by_relevance` as false whenever you give a `sort`.
- **`sort_order`.** Values are case-insensitive. An unrecognized value or `""` is treated as ascending, and when it is omitted the default is ascending too. Whenever the server sends a sort, it sends `asc` or `desc`.
- **Publications.** Only `pmid` and `coreproject` (the default) sort. `appl_ids` returns 200 but doesn't sort; `applid`, `appl_id` and `pub_year` return 500. **Ties are not deterministic**: rows within one core project come back in a different order between calls. The server always sorts by `pmid`.

## include_fields and exclude_fields

- Names are **PascalCase and case-sensitive**: `ApplId` works; `applId`, `APPLID` and `appl_id` return nothing.
- Each of the 46 top-level keys works under its PascalCase name. Watch these: `SubprojectId`, `AgencyIcAdmin`, `MultiyearAwardFlag` (one word, even though the criterion is `multi_year_award_flag`).
- The docs' own example names `OrgName`, `OrgCity` and `OrgState` **return nothing**. Nested sub-fields can't be selected: ask for `Organization` and you get the whole object.
- Invalid names are dropped without an error. An empty list returns empty `{}` records.
- `exclude_fields` also takes only PascalCase; snake_case is ignored. If both lists are sent, exclude wins.
- The publications endpoint ignores `include_fields`.

## Pagination

| | Projects | Publications |
|---|---|---|
| Default / maximum `limit` | 50 / 500 (501 returns 400) | 50 / 500 |
| Maximum `offset` | 14,999 | 9,999 |
| Window (`offset + limit`) | 15,000 (results cut off at the window) | 10,000 |
| `offset: -1` | HTTP **500** | HTTP **500** |
| `limit: 0` | 200, no results, real `total` (a cheap count) | Same |

**Deep offsets with small limits are extremely slow.** In one run, projects at offset 9,999 took 4.5 s with limit 100, 18 s with limit 10, and 165 s with limit 1. Offset 14,999 with limit 1 timed out after 200 s. Other probes were running at the same time, but the pattern held across runs.

- When paging deep, use `limit: 500`, or better, narrow the criteria (by fiscal year, IC and so on).
- Full 500-record pages stay fast at any offset (offset 14,999 with limit 500 answers in about 3 s). The server therefore widens every request at offset >= 9,000 with a limit below 500 to limit 500 and returns only the requested slice (`LIMITS.DEEP_OFFSET` in `src/api/reporter-client.js`). Verified live: offsets 9,999 / 14,999 with limit 1-2 now answer in 2-3 s.
- `summarize_awards` and `search_pis` page with `limit: 500` (only the last page is smaller, when `max_records` isn't a multiple of 500).

## Errors

RePORTER error bodies come in two shapes:

1. **A JSON array of strings, HTML-escaped** (`&#39;`, `&quot;`). Used for deserialization errors and validation messages, e.g. `["Operator must be one of: AND,OR,ADVANCED."]` and `["Invalid Funding Mechanism"]`.
2. **`{"message": "..."}`.** Used for limit and offset 400s, `"Not a valid request."` (bad activity code length, mechanism or COVID code), and **every 500**: `"An unexpected error occurred while processing your request..."`.

The server HTML-unescapes both shapes and puts the text in the tool error.

**Deterministic problems return HTTP 500**: an unsortable field, `offset: -1`, an amount above int32, a bogus `search_id`. So the server **does not retry 500s**. It retries only 429, 502, 503, 504, timeouts and network errors.

**The documented 404 never happens.** Zero matches return 200 with `total: 0`.

## Rate limits

| Service | Policy | Observed | Server default |
|---|---|---|---|
| RePORTER | ≤ 1 request/s. Run large jobs on weekends or 9 PM–5 AM Eastern. IPs that don't comply may be blocked. | `X-Rate-Limit-*` headers with a 1-minute window (a ceiling of about 200/min is inferred, unverified). No 429 seen. | Token bucket at 1 req/s, burst 1, shared by all tools (and by every request in HTTP mode) |
| PubMed E-utilities | 3 req/s without a key, 10 with `NCBI_API_KEY` | Bursts get 429 with `Retry-After: 2` | 2.5 req/s, or 9 with a key |
| iCite | Not documented | No rate-limit headers seen | 2 req/s |

Responses are cached in memory: RePORTER responses keyed by the full request body, and PubMed and iCite results per PMID. The default TTL is 1 hour (`CACHE_TTL`). For bulk needs, use the ExPORTER files at https://reporter.nih.gov/exporter/ rather than the API.

## Publications endpoint

- **Results are link rows only:** `{"coreproject", "pmid", "applid"}`. There are no titles, authors or years. One PMID funded by N projects appears as N rows. `search_id` is null and `properties` is empty, so there is no RePORTER URL.
- **Criteria that work:**
  - `pmids`: ints or numeric strings. Lists of 5,000 are accepted.
  - `core_project_nums`: case-sensitive, `*` wildcards anywhere (prefix, leading, contains). Lists of 1,000 are accepted.
  - Different criteria are ANDed.
- **The `appl_ids` trap.** It returns every row for any PMID linked to that appl_id, including rows for other projects. It matches only a core project's *latest* appl_id; older years return 0.
- **Ignored, so you get all 8.4M rows:** `search_text`, `pub_years`, `fiscal_years`, `pi_names`, `project_nums`, and empty arrays. Leaving out `criteria` entirely returns 400.
- **There is no way to search publications by topic, year or author in RePORTER.**[^publications-probe]

## PubMed ESummary pitfalls

- **Errors come back with HTTP 200.** Check all three channels:
  - a top-level `error` (`"Invalid uid abc..."`, `"Too many UIDs..."`)
  - `esummaryresult` (`["Empty id list - nothing todo"]`)
  - a per-UID `{"error": "cannot get document summary"}`

  The server fails the batch when the response has no `result.uids` list (which is what the first two produce) and skips PMIDs with a per-UID error, which leaves `title: null`. Because PMIDs are validated as digits first, a mixed valid/invalid batch can't occur.
- **Batch limits.** GET URLs above about 4 KB return 414 (that's 450 or more IDs). POST accepts up to **500** IDs for JSON output. The server POSTs 200 at a time.
- **No abstract** is included. Use the `"Has Abstract"` flag in `attributes`. EFetch would be needed for abstract text; the server doesn't call it.
- **Field sources:**
  - DOI: the `articleids` entry with `idtype: "doi"`, falling back to parsing `elocationid`
  - PMCID: `idtype: "pmc"`
  - Journal: `fulljournalname`; the abbreviation is in `source`
- **Identification.** Requests send `tool=nih-reporter-mcp`. An email goes out only if `NCBI_EMAIL` is set.

## iCite pitfalls

- **An unparseable, overflowing or missing `pmids` returns the first 1000 PMIDs in iCite's database with HTTP 200.** Always validate the input and filter the response.
- Missing PMIDs are silently dropped.
- GET URLs above about 4 KB return 413 (500 or more IDs). POST returns 401. The documented 1,000-PMID cap can't be reached. The server sends GET requests of 300 IDs.
- `fl=` trims the fields returned. The single-record endpoint `/api/pubs/<pmid>` ignores `fl`.
- The server normalizes `is_research_article` and `is_clinical` to booleans (accepting `true`/`false` or `"Yes"`/`"No"`), or `null` for anything else.

## Where the official docs are wrong

| Docs say | Observed |
|---|---|
| Text search operator defaults to AND | Defaults to **OR** |
| include_fields such as `OrgName`, `OrgCity` | Return nothing |
| Names are "wildcard enabled" | Substring match on each word |
| `award_amount_range` example shows both bounds | A single bound is silently ignored |
| `opportunity_number` is a criterion (PDF) | The key is `opportunity_numbers`; the singular is ignored |
| Don't send criteria with `search_id` | Both are accepted, and `search_id` wins silently |
| Negative offset is unsupported | Returns 500, not 400 |
| `Other` mechanism = UK + OT + CP | Covers OT and UK; `CP` alone returns 400 |
| Publications: 404 when nothing matches | 200 with `total: 0` |
| Swagger: "System imposed limit is 50" | 50 is the default; 500 is the maximum |

## Unverified

- The RePORTER per-minute ceiling.
- PubMed's 10 req/s with an API key.
- iCite rate limits.
- EFetch batch caps.
- What `outcomes_only` means, and valid `arra_type` values.

[^projects-probe]: NIH RePORTER v2 /v2/projects/search: findings from live probing
[^publications-probe]: NIH RePORTER v2 research report: publications, official docs, NCBI and iCite enrichment
[^swagger]: RePORTER v2 OpenAPI spec, as fetched
[^live-tests]: Live test suite (tests/live), run against the real APIs
