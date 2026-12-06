# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is an MCP (Model Context Protocol) server for the NIH RePORTER API (https://api.reporter.nih.gov/), at v2.0.0. It lets AI assistants search and analyze federally funded research projects (NIH, AHRQ, CDC, FDA, HRSA, SAMHSA, ACF, VA), investigators, and linked publications. Publications are enriched from PubMed (NCBI E-utilities) and NIH iCite.

The stack is plain JavaScript ES modules on Node.js >= 20.12, `@modelcontextprotocol/sdk` 1.32 (`McpServer`), zod 4 and `lru-cache`. There is no build step. Tests use Vitest; linting uses ESLint 10 flat config.

## Critical: Git Commit Policy

**IMPORTANT**: After completing ANY task that modifies files, you MUST create a git commit with a comprehensive message. This ensures we maintain a robust git history for reverting breaking changes.

### Commit Requirements

1. **Always commit after successful task completion** - Every prompt that results in file changes must end with a git commit
2. **Stage all relevant changes** - Use `git add` for all modified files
3. **Write verbose commit messages** that include:
   - Summary line (50 chars or less)
   - Blank line
   - Detailed description of ALL changes
   - List of files modified
   - Rationale for changes
   - Any potential impacts or dependencies

### Commit Message Template

```bash
git add .
git commit -m "$(cat <<'EOF'
<action>: <brief summary>

Detailed changes:
- <specific change 1>
- <specific change 2>
- <specific change 3>

Files modified:
- path/to/file1.js: <what changed>
- path/to/file2.js: <what changed>

Rationale:
<why these changes were made>

Impact:
<any breaking changes or new dependencies>

Request context:
<brief summary of user request>

🤖 Generated with Claude Code
Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

### Example Workflow

```bash
# After implementing a new MCP tool
git add src/tools/search-awards.js src/schemas/tool-schemas.js
git commit -m "$(cat <<'EOF'
feat: Implement search-awards MCP tool for NIH project queries

Detailed changes:
- Created search-awards.js with full parameter validation
- Added JSON schema for award search parameters
- Implemented NIH API query builder with pagination
- Added response transformation for MCP format
- Included error handling for API failures

Files modified:
- src/tools/search-awards.js: New tool implementation
- src/schemas/tool-schemas.js: Added search-awards schema

Rationale:
User requested implementation of core MCP tool for searching NIH awards.
This is the primary tool users will interact with for grant discovery.

Impact:
No breaking changes. This is a new feature addition.
Requires npm install for new dependencies (axios, joi).

Request context:
User asked to implement the search-awards tool as part of initial MCP server setup.

🤖 Generated with Claude Code
Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

## Development Commands

```bash
npm install                 # runtime: Node >= 20.12; dev tooling (Vitest 5, ESLint 10): Node >= 22.13 (.nvmrc pins 22)
cp .env.example .env        # optional; every setting has a default

npm start                   # stdio transport (what MCP clients launch)
npm run start:http          # Streamable HTTP on http://127.0.0.1:3000/mcp (also: --http --port N --host H)
npm run dev                 # node --watch
npm run inspect             # MCP Inspector against src/index.js

npm test                    # unit + protocol + e2e (mocked fetch, no network)
npm run test:unit           # tests/unit only
npm run test:protocol       # tests/protocol + tests/e2e
npm run test:live           # NIH_LIVE=1: tests/live only, real APIs, serial, ~1 req/s; use sparingly
npm run test:coverage       # v8 coverage; thresholds 85% lines/functions/statements, 75% branches
npx vitest run tests/unit/criteria.test.js   # a single file
npm run lint                # eslint src tests scripts
npm run docs:build          # docs/ (OKF v0.3 bundle) -> _site/, strict link/anchor/footnote checks
npm run docs:check          # same checks, writes nothing
npm run format              # prettier
```

Never write to stdout in stdio mode, because stdout carries the JSON-RPC stream. Use `console.error` for diagnostics. This is also why `dotenv` was replaced by `process.loadEnvFile`.

## Architecture Overview

```
src/index.js      CLI (parseArgs: --http, --port, --host, -h), loads .env (DOTENV_PATH or ./.env),
                  loadConfig(process.env), createClients(), then stdio or HTTP transport
src/http-app.js   createHttpApp(): Streamable HTTP with sessions (Mcp-Session-Id -> McpServer+transport map,
                  idle sweep, session cap), Origin check, JSON-RPC error middleware
src/server.js     createClients(config, overrides) -> { cache, pmidCache, reporter, pubmed?, icite }
                  createServer(config, clients) -> McpServer with 5 tools, 2 resources, 3 prompts, INSTRUCTIONS
src/config.js     every env var with defaults (the single source of truth for configuration)
src/schemas/      common.js (zod helpers, pagination, toolResult), criteria.js (project criteria schema +
                  buildProjectCriteria translation + sort whitelist + code lists), outputs.js (outputSchemas)
src/tools/*.js    one factory per tool: createXTool(clients) -> { name, config, handler }
src/api/          http.js (fetch, timeouts, retries, error mapping), reporter-client.js, paging.js (scanProjects:
                  multi-page scans sorted by appl_id, deduped), pubmed-client.js,
                  icite-client.js, publications.js (RePORTER -> PubMed -> iCite pipeline), transformers.js
src/utils/        cache.js (LRU+TTL, byte cap, single-flight wrap, stable keys), rate-limiter.js (FIFO token
                  bucket; acquire(signal) drops cancelled waiters), errors.js
src/resources.js  nih-reporter://guide/search (markdown), nih-reporter://reference/codes (JSON)
src/prompts.js    investigator_portfolio, institution_funding_overview, research_topic_landscape
scripts/docs-site/ build.mjs (OKF bundle -> static site: trust tiers, sources, footnotes, backlinks, tags,
                  search, bundle.json), okf.mjs (bundle reader), render.mjs (markdown-it, GitHub slugs, links)
```

**Tools:** `search_awards`, `summarize_awards`, `get_project`, `search_pis`, `get_publications`. All are read-only and annotated `readOnlyHint`, `idempotentHint` and `openWorldHint`. The full parameter reference is in `docs/tools/<tool>.md` (overview: `docs/TOOLS.md`).

**Request flow:**
1. The SDK validates the arguments against the tool's zod `inputSchema`. The input objects are `.strict()`.
2. The handler translates them into a RePORTER request body. For project criteria this is `buildProjectCriteria()`.
3. `ReporterClient.searchProjects` / `searchPublications` checks the result window, then `cache.wrap()`, then `HttpClient.request()`, which runs the rate limiter, timeout and retries.
4. `transformers.js` turns raw records into summaries or details.
5. `toolResult(structured)` returns `structuredContent` plus a JSON text block. The SDK validates it against `outputSchema`.
6. Any error thrown inside a handler becomes `toolErrorResult(error)`, which returns `isError: true` with `{error: {code, message, retryable, status?, details?}}` (only `{code, message}` for `INTERNAL_ERROR`). Arguments that fail schema validation never reach the handler. For those, the SDK itself returns `isError: true` with plain text (`MCP error -32602: Input validation error: ...`).

**RePORTER endpoints:** there are only two, `POST /v2/projects/search` and `POST /v2/publications/search`. There is no GET-by-ID and no organizations endpoint. `get_project` is a search on `project_nums` or `appl_ids`.

**Shared clients:**
- Two `ResponseCache`s (default TTL 1 h): `cache` for RePORTER responses (500 entries, ~50 MB cap), keyed by path plus a stable-stringified body; and `pmidCache` (10,000 entries) for per-PMID PubMed and iCite data, so enrichment cannot evict searches. `wrap()` is single-flight: concurrent identical requests share one upstream call.
- Each API has its own token bucket:
  - RePORTER: 1 req/s, burst 1 (configurable).
  - PubMed: 2.5 req/s, or 9 req/s with `NCBI_API_KEY`.
  - iCite: 2 req/s.
- In HTTP mode, every session has its own `McpServer` but all reuse the same clients, so the limits hold for the whole process. Sessions exist so `notifications/cancelled` reaches the server that owns the request.
- Multi-page scans go through `scanProjects()` (`src/api/paging.js`), which sorts by `appl_id` desc. Never page on a non-unique sort key such as `fiscal_year`: ties reorder between requests, so pages overlap or skip records.

**Retries:** 429, 502, 503, 504, timeouts and network errors are retried with exponential back-off from 1 s: RePORTER up to `NIH_API_MAX_RETRIES` times (default 3), PubMed and iCite a fixed 2 times. `Retry-After` is honored up to 30 s. HTTP 500 is **not** retried, because RePORTER returns 500 for deterministic request errors such as a bad sort field. Caller cancellation (`extra.signal`) is propagated to the rate-limiter queue, the back-off sleep and `fetch`.

**Error codes** (`src/utils/errors.js`): `INVALID_PARAMS`, `API_ERROR`, `RATE_LIMIT`, `TIMEOUT`, `NOT_FOUND`, `NETWORK_ERROR`, plus `INTERNAL_ERROR` for non-`NIHReporterError` exceptions.

**Configuration** (all optional; see `.env.example`):
- RePORTER: `NIH_API_BASE_URL`, `NIH_API_TIMEOUT` (60000), `NIH_API_MAX_RETRIES` (3), `RATE_LIMIT_REQUESTS_PER_SECOND` (1), `RATE_LIMIT_BURST_CAPACITY` (1)
- NCBI and iCite: `NCBI_ENRICHMENT_ENABLED` (true), `NCBI_EUTILS_BASE_URL`, `NCBI_API_KEY`, `NCBI_EMAIL` (never sent unless set), `NCBI_TIMEOUT` (30000; also used for iCite)
- Cache: `CACHE_ENABLED`, `CACHE_TTL` (3600000), `CACHE_MAX_SIZE` (500), `CACHE_MAX_BYTES` (50000000), `CACHE_PMID_MAX_SIZE` (10000)
- Server: `MCP_TRANSPORT=http`, `MCP_HTTP_PORT` (3000), `MCP_HTTP_HOST` (127.0.0.1), `MCP_HTTP_ALLOWED_ORIGINS`, `MCP_HTTP_ALLOWED_HOSTS`, `MCP_HTTP_SESSION_TTL_MS` (1800000), `MCP_HTTP_MAX_SESSIONS` (100), `DOTENV_PATH`

## NIH RePORTER API: Key Gotchas

These were verified by live probing on 2026-12-04. The digest is in `docs/API_NOTES.md`; the raw evidence is in `docs/research/`. The main lesson: **the API fails silently.** A malformed filter is dropped, and the whole database comes back with HTTP 200 (about 3M projects, or 8.4M publication rows).

1. **Unknown criteria keys, empty arrays and empty criteria are ignored**, which returns everything. That is why every schema is `.strict()`, arrays have `.min(1)`, and `projectCriteriaSchema` requires at least one real criterion.
2. **`advanced_text_search` without `search_field` is ignored.** A missing `operator` means OR, not AND as the docs say. Always send both.
3. **A one-sided `award_amount_range` is ignored.** Always send both bounds (0 and int32 max). Values above int32 return HTTP 500.
4. **`is_agency_admin: false` with `is_agency_funding: false` drops the `agencies` filter.** The `agency_match` enum keeps that combination from ever being sent.
5. **Some matching is case-sensitive:** `org_states`, `cong_dists`, `covid_response`, and `core_project_nums` on the publications endpoint. The schemas uppercase or enum-validate these values.
6. **`pi_names` and `po_names` must be objects.** A comma in `any_name` matches nothing, so `toNameCriteria()` splits "Last, First". Matching is a case-insensitive substring match on each token, with tokens ANDed.
7. **`to_date` is compared as midnight**, so the server sends `T23:59:59`.
8. **Most `sort_field` values return HTTP 500.** Only the whitelist in `PROJECT_SORT_FIELDS` is allowed. Publications sort by `pmid`, because ties on the default sort are nondeterministic.
9. **Result windows:** projects stop at offset + limit 15,000 and publications at 10,000. The page size is 1-500. Small limits at deep offsets can take minutes on NIH's side, so `ReporterClient` widens any request at offset >= 9,000 to limit 500 and slices the result (`LIMITS.DEEP_OFFSET`).
10. **`include_fields` must be PascalCase** (`ApplId`, `ProjectTitle`). Invalid names are dropped silently, and `[]` returns empty objects.
11. **`include_active_projects` with `fiscal_years` widens the results** (a union); on its own it filters to active projects.
12. **Activity codes must be exactly 3 characters**; anything else returns HTTP 400. `agencies: ["CDC"]` matches almost nothing, so use `ALLCDC`.
13. **The publications endpoint returns only `{coreproject, pmid, applid}`.** It ignores text, year, PI and full-project-number filters. Its `appl_ids` filter matches only a core project's *latest* appl_id and is not a row filter, so the server resolves appl_ids to core numbers through a project search.
14. **`meta.properties.URL` is malformed** (`https:/`). Build the URL from `search_id` instead.
15. **Error bodies** are either `["msg", ...]` with HTML entities escaped, or `{"message": "..."}`. `summarizeErrorBody()` handles both.
16. **Subprojects** (records with a non-null `subproject_id`) sum to their parent award. Exclude them from funding totals.
17. **PubMed ESummary reports some errors with HTTP 200.** For iCite, a missing or invalid `pmids` parameter returns 1000 unrelated records, and URLs above about 4 KB fail. Batch requests and post-filter the results.
18. **NIH usage policy:** at most 1 request per second; run large jobs on weekends or between 9 PM and 5 AM Eastern.

## How to Add a Tool

1. **Create `src/tools/my-tool.js`** that exports `myToolInput` (a strict zod object) and a factory:
   ```javascript
   export function createMyTool({ reporter, pubmed, icite }) {
     return {
       name: 'my_tool',
       config: {
         title: 'Human-readable title',
         description: 'What it does, key limits, and when to use another tool instead',
         inputSchema: myToolInput,          // reuse projectCriteriaSchema / pagination() where possible
         outputSchema: myToolOutput,        // add it to src/schemas/outputs.js
         annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
       },
       handler: async (args, extra) => {
         try {
           const body = { criteria: buildProjectCriteria(args.criteria), offset: 0, limit: 25 };
           const response = await reporter.searchProjects(body, { signal: extra?.signal });
           return toolResult({ meta: { /* ... */ }, request: body.criteria, results: response.results.map(toProjectSummary) });
         } catch (error) {
           return toolErrorResult(error);
         }
       },
     };
   }
   ```
2. **Add the factory to the `tools` array in `createServer()`** (`src/server.js`), and update `INSTRUCTIONS` there.
3. **Use the API clients.** Never call `fetch` directly; the clients give you rate limiting, caching, retries and error mapping. If you need a new RePORTER criterion, add it to `projectCriteriaShape` and `buildProjectCriteria()` in `src/schemas/criteria.js`, and verify its behavior against the live API first.
4. **Add tests:**
   - unit tests in `tests/unit/`
   - protocol tests (via an in-memory client) in `tests/protocol/`
   - optionally, a live test in `tests/live/`
   Inject a mocked `fetch` through `createClients(config, { fetch, sleep, rateLimiter })`.
5. **Update docs:** `README.md` (tools table), `CHANGELOG.md`, and `mcp.json` (tool list). In the OKF docs bundle, add a `docs/tools/<tool>.md` concept (copy a sibling's frontmatter; set `generated.at`; cite sources with `[^source-id]` footnotes), list it in `docs/tools/index.md` and the `docs/TOOLS.md` table, and add a dated line to `docs/log.md`. Run `npm run docs:check`. Never add a `verified` entry for content you wrote.

## Special Agent: mcp-server-architect

This repository includes a specialized agent (`mcp-server-architect`, defined in `.claude/agents/mcp-server-architect.md`) that has deep expertise in:
- MCP server architecture and specification
- Node.js/TypeScript implementation patterns
- NIH RePORTER API integration
- Data transformation pipelines

Use `/agents mcp-server-architect` when you need expert guidance on:
- Designing new MCP tools
- Optimizing API integration
- Implementing complex search features
- Troubleshooting server issues

## Project Status

**Current state:** v2.0.0 is implemented. Five tools, two resources and three prompts are available over stdio and Streamable HTTP (with sessions). The v1 documentation is archived in `docs/archive/v1/` and is kept for history only; don't treat it as current. Breaking changes and the v1-to-v2 parameter migration table are in `CHANGELOG.md`.

**Possible next steps:**
- Watch for RePORTER API changes. Re-run `npm run test:live` periodically (off-hours).
- Publish to npm. Until then, users run the server with `npx -y github:tyson-swetnam/nih-reporter-mcp`.

## NIH Data Model Reference

Raw RePORTER project fields are snake_case. The ones the server uses most:

| Field | Notes |
|---|---|
| `appl_id` | Application ID; identifies one fiscal-year record |
| `project_num` / `core_project_num` | Full number, e.g. `5R01GM123456-06`, and core number, e.g. `R01GM123456` (activity code + IC + serial) |
| `subproject_id` | A string. Non-null for subprojects of multi-project awards. |
| `fiscal_year`, `award_amount` | Funding for that fiscal year. `direct_cost_amt` and `indirect_cost_amt` are also available. |
| `activity_code`, `award_type`, `mechanism_code_dc` | For example `R01`; application type `1`-`9`; funding mechanism `RP`, `SB`, ... |
| `agency_ic_admin` / `agency_ic_fundings` | `{abbreviation, name, code}` for the administering IC, and per-IC funding rows (`fy`, `total_cost`, ...) |
| `principal_investigators` | `[{profile_id, first_name, middle_name, last_name, full_name, is_contact_pi, title}]` |
| `program_officers` | `[{first_name, last_name, full_name}]` |
| `organization` | `{org_name, org_city, org_state, org_country, org_zipcode, dept_type, primary_uei, primary_duns, org_ipf_code}`; `organization_type` is `{name, code}` |
| `project_start_date`, `project_end_date`, `budget_start`, `budget_end`, `award_notice_date`, `date_added` | ISO strings with no time zone (`2024-02-01T00:00:00`); may be null |
| `abstract_text`, `phr_text`, `project_title` | Free text. `terms` is `<a><b>`-delimited, and `pref_terms` and `spending_categories_desc` are `;`-delimited. |
| `full_study_section`, `cong_dist`, `opportunity_number`, `covid_response`, `is_active`, `project_detail_url` | |

`transformers.js` maps these fields to the compact output shape. In that shape, `title`, `contact_pi`, `organization`, `agency_ic_admin` (abbreviation) and `reporter_url` are flattened, and missing values become `null`. Publication link rows are `{coreproject, pmid, applid}`. PubMed fields come from ESummary (`normalizeSummary`), and iCite fields are `citation_count`, `relative_citation_ratio`, `nih_percentile`, `expected_citations_per_year`, `is_research_article` and `is_clinical`.
