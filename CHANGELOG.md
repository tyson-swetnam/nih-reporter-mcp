# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Documentation

- `docs/` is now an [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) v0.3 bundle, published at https://tyson-swetnam.github.io/nih-reporter-mcp/. Every current page has OKF frontmatter (type, description, tags, provenance) and footnotes that cite its sources; archived 1.x pages are marked deprecated and point to their replacements.
- The tool reference is split into one page per tool under `docs/tools/`; `docs/TOOLS.md` is now an overview. The client guide moved to `docs/guides/client-configuration.md` (the old path still resolves), and there is a new `docs/guides/getting-started.md`.
- New `scripts/docs-site/` generator, `npm run docs:build` / `npm run docs:check`, and a GitHub Actions workflow that validates the bundle with the official OKF validator and deploys it to GitHub Pages.

## [2.0.0] - 2026-12-04

A full rebuild on `@modelcontextprotocol/sdk` 1.32. Each tool was rewritten against API behavior verified by live probing (see `docs/research/`). Many 1.x parameters were silently ignored by NIH RePORTER, so a filter could fall away and return the whole database.

### Breaking changes

- **Node.js 20.12 or newer is required** (1.x needed 18). The server uses `process.loadEnvFile` and the global `fetch`.
- **Tool input shapes changed.** Every input object is strict, so unknown keys, empty arrays and empty criteria are now rejected instead of ignored. See the [migration table](#migrating-from-1x).
- **Tool output shapes changed.** Each tool returns `structuredContent` that matches a declared `outputSchema`. All tools except `get_project` return `meta` (paging or coverage), `request` (the criteria actually sent to RePORTER) and the results; `get_project` returns `project`, `fiscal_year_history`, `notes` and optional `subprojects` / `publications`. Project records are normalized to stable snake_case fields with `null` for missing values.
- **Tool errors** are returned as results with `isError: true`.
  - Errors raised while a tool runs return a body of `{ "error": { "code", "message", "status"?, "retryable", "details"? } }` (`INTERNAL_ERROR` has only `code` and `message`).
  - Schema validation failures return the SDK's plain-text `MCP error -32602: Input validation error: …` message. `PAGINATION_LIMIT` was folded into `INVALID_PARAMS`, and `UNKNOWN_ERROR` was renamed `INTERNAL_ERROR`.
- **Configuration:**
  - `MCP_SERVER_NAME` and `MCP_SERVER_VERSION` were removed.
  - Default changes: `NIH_API_TIMEOUT` 30000 → 60000; `RATE_LIMIT_BURST_CAPACITY` 5 → 1, so NIH's 1 req/s limit is never exceeded; `CACHE_MAX_SIZE` 1000 → 500.
  - `.env` is now loaded with Node's `process.loadEnvFile` instead of `dotenv`: from the working directory, or from the file named by `DOTENV_PATH` (dotenv's `DOTENV_CONFIG_PATH` is no longer read).
- **`.mcp.json` is no longer tracked** (merged from #1): copy `.mcp.json.example`, which uses `${VAR:-default}` placeholders. The unused v1 `RATE_LIMIT_ENABLED` setting was dropped from it.
- **Dependencies:** `axios`, `dotenv` and `jest` were removed; `zod` 4 was added. `dotenv` 17+ writes to stdout, which corrupts the stdio transport.
- **HTTP 500 responses from RePORTER are no longer retried.** RePORTER uses them for deterministic request errors.

### Added

- **`summarize_awards` tool:**
  - Funding totals, mean and median award, and unique core projects, organizations and PIs.
  - Top-N breakdowns by `fiscal_year`, `admin_ic`, `organization`, `org_state`, `org_country`, `activity_code`, `funding_mechanism`, `organization_type` or `contact_pi`.
  - Analyzes up to 10,000 records and sends progress notifications. Subprojects are excluded by default.
- **Streamable HTTP transport:**
  - Start it with `--http` or `MCP_TRANSPORT=http`.
  - `POST /mcp` / `GET /mcp` / `DELETE /mcp` with sessions (`Mcp-Session-Id`), plus `GET /healthz`. `--port`, `--host`, `MCP_HTTP_PORT` and `MCP_HTTP_HOST` set the address.
  - Sessions let `notifications/cancelled` reach the server instance running the call, so a cancelled scan stops paging NIH. Idle sessions close after `MCP_HTTP_SESSION_TTL_MS` (30 min); `MCP_HTTP_MAX_SESSIONS` (100) caps open sessions.
  - `Origin` is validated (localhost origins plus `MCP_HTTP_ALLOWED_ORIGINS`); `MCP_HTTP_ALLOWED_HOSTS` enables Host validation on non-localhost binds. Malformed or oversized bodies get JSON-RPC errors instead of Express's HTML error page.
  - The rate limiters and caches are shared by all sessions.
- **Resources:** `nih-reporter://guide/search` (how each filter matches, plus limits) and `nih-reporter://reference/codes` (valid codes).
- **Prompts:** `investigator_portfolio`, `institution_funding_overview` and `research_topic_landscape`.
- **Tool metadata:** titles, `readOnlyHint`/`idempotentHint`/`openWorldHint` annotations, and server instructions.
- **New criteria for `search_awards` and `summarize_awards`:**
  - `agency_match`
  - `multi_year_award_only` (sent to the API as `multi_year_award_flag`)
  - `sub_project_only`
  - `award_types` as application type codes
  - `text_search.fields`
  - `pi_names` and `po_names` accept both plain strings ("First Last" or "Last, First") and name objects.
- **Sorting:** `sort.field` takes any of 21 sort fields that were verified to sort correctly.
- **`detail: "summary" | "full"`** on `search_awards`. Summaries request only the fields they need through RePORTER `include_fields`.
- **`get_project` additions:**
  - an `appl_id` lookup
  - a `fiscal_year_history` array
  - `include_subprojects` and `publication_limit`
  - a fallback for numbers that only identify subprojects
- **`get_publications` additions:**
  - `core_project_nums` (with `*` wildcards) and `appl_ids` criteria
  - `pagination`, `sort_order`, `enrich` (PubMed metadata, on by default) and `include_citation_metrics` (NIH iCite)
- **`search_pis` additions:** `pi_profile_id`, `org_states` and `max_records`. Investigators are grouped by NIH profile ID, and subproject amounts are not double-counted.
- **New configuration:** `NIH_API_MAX_RETRIES`, `NCBI_ENRICHMENT_ENABLED`, `NCBI_EUTILS_BASE_URL`, `NCBI_API_KEY`, `NCBI_EMAIL` (sent only if set) and `NCBI_TIMEOUT`.
- **Test suite:** Vitest, with unit, protocol, e2e and opt-in live tests (`npm run test:live`). Fixtures were captured from the live API. The dev tooling (Vitest 5, ESLint 10) needs Node 22.13+ or 24+, even though the server itself runs on 20.12+.

### Fixed

- **Text search:**
  - `search_field` is now always sent. Without it RePORTER ignored the text search and returned every project.
  - The default operator is now AND. RePORTER's default is OR, contrary to its docs.
- **Award amounts:** a one-sided `min_award_amount` or `max_award_amount` was silently ignored. `award_amount_range` now always sends both bounds.
- **Agency filters:** `is_agency_admin: false` together with `is_agency_funding: false` dropped the agency filter. This combination can no longer be expressed.
- **Case-sensitive values:** lowercase `org_states` and `cong_dists` values matched nothing. They are now uppercased.
- **Date ranges:** a `to_date` on the same day as `from_date` missed records with a timestamp. `to_date` now covers the whole day.
- **Sorting:** `sort_field: "project_num"` caused HTTP 500. Sort fields are now whitelisted.
- **Activity codes:** the old `award_types` was really an activity-code filter. Codes are now validated to exactly 3 characters (other lengths gave HTTP 400).
- **Funding mechanisms:** 1.x examples such as `R`, `P` and `U` were invalid. `funding_mechanism` now validates against the real codes (`RP`, `SB`, `RC`, ...).
- **Active projects:** `include_active_projects` was documented as "only active projects". Combined with `fiscal_years` it actually widens the results, and it is now documented that way.
- **`get_publications`:**
  - RePORTER only returns `{coreproject, pmid, applid}` and ignores text, year and full-project-number filters. The server now sends only the criteria RePORTER supports.
  - Full project numbers are converted to core numbers, and appl_ids are resolved through a project search.
  - Results are sorted by PMID for stable pagination and enriched from PubMed.
- **Stable paging:** multi-page scans (`summarize_awards`, `search_pis`, `get_project` subproject history) sorted by `fiscal_year`, which has tens of thousands of ties whose order can change between requests, so pages could overlap or skip records. They now sort by the unique `appl_id` (newest first) and drop any duplicate. `search_awards` without a sort or text search also defaults to `appl_id desc`.
- **Names:** a name with no usable part (`","`, `".", {last_name: "*"}`) produced an empty criterion that RePORTER ignored, and `search_pis` then reported every PI on every scanned record. Such names are rejected, and `search_pis` matching fails closed. `"Smith, John, Jr"` now splits at the first comma instead of dropping text after the second.
- **`get_project`:** a core-number query with more than 100 fiscal-year records truncated the history silently and reported the capped count; it now fetches the full history and reports the true count.
- **`get_publications`:** a PMID whose link rows straddled a page boundary lost some of its projects; the boundary PMID's rows are now fetched. Full project numbers passed as `core_project_nums` (which matched nothing) are converted to core numbers.
- **Cancellation:** a cancelled call kept its place in the rate-limiter queue and used up a 1-second slot, and retry back-off sleeps ignored cancellation. Cancelled waiters now leave the queue at once.
- **Caching:** PubMed and iCite per-PMID entries shared the 500-entry RePORTER cache, so one large publication call evicted every cached search. They now have their own cache (`CACHE_PMID_MAX_SIZE`), the RePORTER cache has a byte cap (`CACHE_MAX_BYTES`), and concurrent identical requests share one upstream call (one caller cancelling never fails another; a still-live caller re-runs the request).
- **Transformers:** about 15 output fields read field names that do not exist in RePORTER responses. They now use the real names.
- **RePORTER URLs:** `reporter_search_url` is built from `search_id`. The API's own `meta.properties.URL` is malformed.
- **Error messages:** HTML-escaped RePORTER error messages are decoded.

### Removed

- `get_project` options `include_patents` and `include_clinical_studies`. The RePORTER API provides neither.
- `include_fields` and `exclude_fields` in `search_awards` criteria (use `detail`).
- The `phrtext` and `all` values of the 1.x `advanced_text_search.search_field`. RePORTER rejects `phrtext` with HTTP 400, so public health relevance text was never searchable; `all` is now what you get by omitting `text_search.fields`.

### Migrating from 1.x

| Tool | 1.x parameter | 2.0 parameter | Notes |
|---|---|---|---|
| `search_awards` | `criteria.award_types` (activity codes such as `"R01"`) | `criteria.activity_codes` | `award_types` still exists but now means **application type** codes (`"1"` new, `"2"` renewal, `"5"` non-competing, ...) |
| `search_awards` | `criteria.advanced_text_search: {operator, search_field, search_text}` | `criteria.text_search: {query, operator, fields}` | `operator` defaults to `and`. `fields` is any of `projecttitle`, `abstracttext`, `terms`; omit it to search all three. `phrtext` was dropped. |
| `search_awards` | top-level `sort_field`, `sort_order` | `sort: {field, order}` | `order` defaults to `desc`. `project_num` is no longer a valid field (it caused HTTP 500). |
| `search_awards` | `criteria.include_fields`, `criteria.exclude_fields` | removed | Use `detail: "summary"` (default) or `"full"` |
| `search_awards` | `criteria.min_award_amount`, `criteria.max_award_amount` | `criteria.award_amount_range: {min_amount, max_amount}` | Either bound may be omitted; the server fills in the other |
| `search_awards` | `criteria.is_agency_admin`, `criteria.is_agency_funding` | `criteria.agency_match: "admin" \| "funding" \| "admin_or_funding"` | Requires `agencies`. The default is `admin`. |
| `search_awards` | none | `criteria.multi_year_award_only` | New; sent to RePORTER as `multi_year_award_flag` |
| `search_awards` | `criteria.po_names` (objects only) | `criteria.po_names` | Also accepts plain strings |
| `search_awards` | `criteria.funding_mechanism` (`"R"`, `"P"`, ...) | `criteria.funding_mechanism` | Must be a valid code: `RP`, `SB`, `RC`, `OR`, `TR`, `TI`, `CO`, `NSRDC`, `SRDC`, `IAA`, `IM`, `Other` |
| `search_awards` | `criteria.include_active_projects` | unchanged name | Combined with `fiscal_years`, this *adds* active projects from other years |
| `get_project` | `project_number` (required) | `project_number` or `appl_id` | Give exactly one. Use a full core number such as `"R01GM123456"`: a bare serial like `"GM123456"` is a substring match that can also hit other activity codes sharing that serial. |
| `get_project` | `include_patents`, `include_clinical_studies` | removed | Not available from the RePORTER API |
| `get_project` | none | `include_subprojects`, `publication_limit` | New |
| `get_publications` | `criteria.text_search`, `criteria.pub_years` | removed | RePORTER never supported them; they returned all 8.4M link rows. Find projects with `search_awards` first. |
| `get_publications` | `criteria.project_nums` | `criteria.project_nums` | Now converted to core project numbers (RePORTER ignored full numbers) |
| `get_publications` | none | `criteria.core_project_nums`, `criteria.appl_ids` | New. `core_project_nums` supports `*` wildcards. |
| `get_publications` | `criteria.pmids` (strings) | `criteria.pmids` | Integers or numeric strings |
| `get_publications` | top-level `offset`, `limit` | `pagination: {offset, limit}` | `offset + limit` must be at most 10,000 |
| `get_publications` | none | `sort_order`, `enrich`, `include_citation_metrics` | New |
| `search_pis` | `offset`, `limit` | `max_records` (1-2000, default 500) | The tool scans project records and aggregates them per investigator |
| `search_pis` | `pi_name` (required) | `pi_name` or `pi_profile_id` | Give at least one |
| `search_pis` | `include_projects` (default `true`) | `include_projects` (default `false`) | The default changed |
| `search_pis` | none | `org_states` | New |
| none | none | `summarize_awards` | New tool |

## [1.0.0] - 2025-10-04

The first release: `search_awards`, `get_project`, `search_pis` and `get_publications` on `@modelcontextprotocol/sdk` 0.5. The 1.x documentation is archived in [docs/archive/v1/](docs/archive/v1/).

[2.0.0]: https://github.com/tyson-swetnam/nih-reporter-mcp/compare/07b9fbb...main
