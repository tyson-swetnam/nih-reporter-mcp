# NIH RePORTER MCP Server

An [MCP](https://modelcontextprotocol.io) server for the [NIH RePORTER API](https://api.reporter.nih.gov/). It lets AI assistants search federally funded research projects from NIH, AHRQ, CDC, FDA, HRSA, SAMHSA, ACF and VA, summarize funding, look up investigators, and list linked publications. Publications are enriched with PubMed metadata and, optionally, NIH iCite citation metrics.

- Five read-only tools. Each has strict input validation and typed `structuredContent` output.
- Two reference resources and three prompt templates for common research workflows.
- Runs over stdio (Claude Desktop, Claude Code and other MCP clients) or as a Streamable HTTP server with sessions.
- Enforces NIH's limit of 1 request per second, caches responses for an hour, and retries transient failures.
- Works around the RePORTER API's silent-failure traps (see [How NIH API quirks are handled](#how-nih-api-quirks-are-handled)).

**Documentation:** https://tyson-swetnam.github.io/nih-reporter-mcp/ (built from [`docs/`](docs/index.md), an [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) v0.3 bundle).

Version 2.0.0 is built on `@modelcontextprotocol/sdk` 1.32 and zod 4. Tool parameters changed from 1.x; see [CHANGELOG.md](CHANGELOG.md) for the migration table.

## Quick start

Requires **Node.js 20.12 or newer**. No API key is needed: the RePORTER API is public.

### Option A: run straight from GitHub with npx

```bash
npx -y github:tyson-swetnam/nih-reporter-mcp
```

The server speaks MCP on stdio. On its own it just waits for a client, so normally you let your MCP client launch it (see below).

### Option B: clone and install

```bash
git clone https://github.com/tyson-swetnam/nih-reporter-mcp.git
cd nih-reporter-mcp
npm install
npm start            # stdio
npm run inspect      # open the MCP Inspector against the local server
```

### Claude Desktop

Edit `claude_desktop_config.json`. On macOS it is in `~/Library/Application Support/Claude/`; on Windows it is in `%APPDATA%\Claude\`.

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "npx",
      "args": ["-y", "github:tyson-swetnam/nih-reporter-mcp"]
    }
  }
}
```

To run a local clone instead:

```json
{
  "mcpServers": {
    "nih-reporter": {
      "command": "node",
      "args": ["/absolute/path/to/nih-reporter-mcp/src/index.js"],
      "env": { "NCBI_API_KEY": "optional-ncbi-key" }
    }
  }
}
```

On Windows, launch npx through `cmd`: `"command": "cmd", "args": ["/c", "npx", "-y", "github:tyson-swetnam/nih-reporter-mcp"]` (see [MCP client configuration](docs/guides/client-configuration.md#windows)). Put settings in the `env` block. Claude Desktop does not start the server in the repo directory, so a relative `.env` file there will not be found unless you set an absolute `DOTENV_PATH`.

### Claude Code

```bash
# From GitHub
claude mcp add nih-reporter -- npx -y github:tyson-swetnam/nih-reporter-mcp

# From a local clone, with an optional NCBI key, available in all your projects
claude mcp add nih-reporter -s user -e NCBI_API_KEY=your-key -- node /absolute/path/to/nih-reporter-mcp/src/index.js
```

Inside this repository, run `cp .mcp.json.example .mcp.json` to register the local server (`node src/index.js`) for Claude Code. `.mcp.json` is gitignored because MCP configs often hold API keys; the example uses `${VAR:-default}` placeholders that Claude Code expands from your environment.

## HTTP mode

```bash
npm run start:http                                   # http://127.0.0.1:3000/mcp
node src/index.js --http --port 8080 --host 127.0.0.1
MCP_TRANSPORT=http MCP_HTTP_PORT=8080 node src/index.js
```

| Route | Behavior |
|---|---|
| `POST /mcp` | MCP Streamable HTTP endpoint. `initialize` (without `Mcp-Session-Id`) opens a session; later requests carry the header. |
| `GET /mcp` | Server-to-client SSE stream for a session (needs `Mcp-Session-Id`) |
| `DELETE /mcp` | Ends a session |
| `GET /healthz` | `{"status":"ok","name":"nih-reporter-mcp","version":"2.0.0"}` |

Each session gets its own MCP server instance, so cancelling a tool call (`notifications/cancelled`) stops its NIH requests. Idle sessions close after `MCP_HTTP_SESSION_TTL_MS` (30 minutes). The rate limiters and caches are shared by all sessions, so the 1 req/s NIH limit holds for the whole process. Requests with a browser `Origin` other than localhost (or `MCP_HTTP_ALLOWED_ORIGINS`) get 403. `--port` and `--host` override `MCP_HTTP_PORT` and `MCP_HTTP_HOST`.

Connect Claude Code to a running HTTP server:

```bash
claude mcp add --transport http nih-reporter http://127.0.0.1:3000/mcp
```

> **Security:** HTTP mode has no authentication. When it is bound to a localhost address (the default), the SDK's DNS-rebinding protection is applied. If you bind to `0.0.0.0` or a public interface, that protection is off. Put the server behind a reverse proxy that handles authentication and TLS.

## Tools

All tools are read-only (`readOnlyHint`, `idempotentHint`, `openWorldHint`). Each returns `structuredContent` that matches its `outputSchema`, plus the same JSON as a text block. Every error comes back as a tool result with `isError: true`, so the model can correct its request.

- **Arguments that fail schema validation** are rejected by the SDK before any API call, with a plain-text message (`MCP error -32602: Input validation error: Invalid arguments for tool …`). This covers unknown keys, empty arrays, empty criteria and bad formats.
- **Errors raised while a tool runs** return JSON: `{ "error": { "code", "message", "retryable", ... } }` (`INTERNAL_ERROR` carries only `code` and `message`). The codes are `INVALID_PARAMS`, `NOT_FOUND`, `API_ERROR`, `RATE_LIMIT`, `TIMEOUT`, `NETWORK_ERROR` and `INTERNAL_ERROR`.

| Tool | Purpose |
|---|---|
| `search_awards` | Search projects with 34 criteria keys, sorting and pagination. Returns compact summaries or full detail. |
| `summarize_awards` | Funding totals, mean/median and top-N breakdowns (by fiscal year, institute, organization, state, activity code, ...) for the same filters. |
| `get_project` | Full detail for one project number or appl_id, its fiscal-year funding history, and optionally its subprojects and publications. |
| `search_pis` | Find investigators by name or profile ID and summarize each one's portfolio, grouped by NIH profile ID. |
| `get_publications` | PubMed publications linked to projects (by core or full project number, appl_id or PMID), with PubMed metadata and optional iCite metrics. |

The full reference, covering every parameter, output field and error, starts at [docs/TOOLS.md](docs/TOOLS.md), with one page per tool under [docs/tools/](docs/tools/index.md). Each RePORTER record is **one fiscal year** of a grant. `5R01GM123456-06` is a full project number; `R01GM123456` is the core number that groups all of its years.

### `search_awards`

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `criteria` | object | required | Filters, combined with AND. At least one is required. See the criteria table below. |
| `pagination` | `{offset, limit}` | `{0, 25}` | `limit` is 1-500. `offset + limit` must be at most 15,000 (the RePORTER result window). |
| `sort` | `{field, order}` | relevance or API default | `order` is `asc` or `desc` (default `desc`). Fields: `fiscal_year`, `award_amount`, `direct_cost_amt`, `indirect_cost_amt`, `project_start_date`, `project_end_date`, `award_notice_date`, `budget_start`, `budget_end`, `date_added`, `appl_id`, `core_project_num`, `activity_code`, `funding_mechanism`, `admin_ic`, `contact_pi_name`, `pi_last_name`, `org_name`, `org_state`, `cong_dist`, `is_active`. |
| `detail` | `summary` or `full` | `summary` | `full` adds the abstract, public health relevance, all PIs and POs, costs by institute, study section, terms and spending categories. |

**Criteria** (shared by `search_awards` and `summarize_awards`; unknown keys are rejected):

| Group | Keys |
|---|---|
| Text | `text_search: {query, operator, fields}`. `operator` is `and` (default), `or` or `advanced` (AND/OR/NOT with parentheses). `fields` is any of `projecttitle`, `abstracttext`, `terms`; omit it to search all three. Matching is on whole words; use "quoted phrases" for phrases. |
| People | `pi_names`, `po_names` (strings such as "First Last" or "Last, First", or `{first_name, last_name, middle_name, any_name}` objects), `pi_profile_ids`, `multi_pi_only` |
| Organizations | `org_names` (all words, any order), `org_names_exact_match`, `org_cities` (prefix), `org_states` (2-letter), `org_countries`, `cong_dists` ("NM-01"), `dept_types`, `organization_type` |
| Time | `fiscal_years`, `include_active_projects` (combined with `fiscal_years`, this *widens* the results), `project_start_date`, `project_end_date`, `award_notice_date`, `date_added` (each `{from_date, to_date}`, inclusive), `newly_added_projects_only` |
| Funding | `agencies` ("NCI", "NIMH", "OD", "AHRQ", "ALLCDC", ...), `agency_match` (`admin` (default), `funding` or `admin_or_funding`), `activity_codes` ("R01"), `award_types` (application type `1`-`9`, `4C`, `4N`), `funding_mechanism` (`RP`, `SB`, `RC`, ...), `award_amount_range: {min_amount, max_amount}`, `opportunity_numbers`, `spending_categories: {values, match_all}`, `covid_response`, `multi_year_award_only` |
| Identifiers | `project_nums` (full, core, or with a trailing `*` wildcard), `appl_ids` |
| Subprojects | `exclude_subprojects`, `sub_project_only` |

The valid codes are listed in the `nih-reporter://reference/codes` resource.

### `summarize_awards`

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `criteria` | object | required | The same criteria as `search_awards`. Subprojects are excluded unless you set `exclude_subprojects: false` or `sub_project_only: true`. |
| `group_by` | array (1-5) | `["fiscal_year", "admin_ic"]` | Any of `fiscal_year`, `admin_ic`, `organization`, `org_state`, `org_country`, `activity_code`, `funding_mechanism`, `organization_type`, `contact_pi` |
| `top_n` | 1-100 | 15 | Groups returned per dimension, largest first. `fiscal_year` always returns every year. |
| `max_records` | 1-10,000 | 2000 | Records analyzed, newest applications first (by appl_id), at 500 per request (about 1 request per second). `meta.complete` reports whether every match was covered. |

The tool sends MCP progress notifications when the client supplies a `progressToken`.

### `get_project`

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `project_number` | string | none | Full number ("5R01GM123456-06") or core number ("R01GM123456"). A core number returns the most recent fiscal year. No wildcards. |
| `appl_id` | integer | none | Give exactly one of `project_number` or `appl_id`. |
| `include_subprojects` | boolean | `false` | Subprojects of a multi-project award for the same fiscal year |
| `include_publications` | boolean | `false` | Publications linked to the core project, PubMed-enriched |
| `publication_limit` | 1-500 | 25 | The most recent publications first |

### `search_pis`

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `pi_name` | string | none | "First Last", "Last, First" or a last name. Each word is a case-insensitive substring match. |
| `pi_profile_id` | integer | none | Give at least one of `pi_name` or `pi_profile_id`. |
| `organization` | string | none | Organization name (every word must appear) |
| `org_states` | string[] | none | 2-letter codes |
| `fiscal_years` | integer[] | none | |
| `max_records` | 1-2000 | 500 | Project-year records scanned, newest applications first (by appl_id). `meta.complete` reports coverage. |
| `include_projects` | boolean | `false` | Adds each investigator's projects (the latest year per core project) |

### `get_publications`

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `criteria.core_project_nums` | string[] | none | Supports `*` wildcards ("R01GM1234*", "*GM123456") |
| `criteria.project_nums` | string[] | none | Full numbers, converted to core numbers |
| `criteria.appl_ids` | integer[] | none | Resolved to core numbers through a project search |
| `criteria.pmids` | (integer or numeric string)[] | none | Give at least one criterion. `core_project_nums`, `project_nums` and `appl_ids` are merged (ORed); `pmids` further restricts them (AND). |
| `pagination` | `{offset, limit}` | `{0, 25}` | `offset + limit` must be at most 10,000 |
| `sort_order` | `desc` or `asc` | `desc` | Sorts by PMID, so `desc` puts the newest first |
| `enrich` | boolean | `true` | Adds title, journal, authors, date, DOI and PMCID from PubMed |
| `include_citation_metrics` | boolean | `false` | Adds iCite citation count, relative citation ratio (RCR) and NIH percentile |

RePORTER **cannot** search publications by keyword, year or author. Find projects with `search_awards` first, then pass their core numbers.

## Examples

These are real responses (fetched December 2026), shortened with `…`.

**1. Find the largest FY2024 awards that mention "wildfire smoke".**

```json
{ "criteria": { "text_search": { "query": "\"wildfire smoke\"" }, "fiscal_years": [2024] },
  "sort": { "field": "award_amount" }, "pagination": { "limit": 2 } }
```

```json
{
  "meta": { "total": 32, "offset": 0, "limit": 2, "returned": 2, "has_more": true, "next_offset": 2,
            "sort": "award_amount desc", "sorted_by_relevance": false,
            "reporter_search_url": "https://reporter.nih.gov/search/iKTQMIa94UWG3nrAXIo7dQ/projects" },
  "request": { "advanced_text_search": { "operator": "and", "search_field": "all", "search_text": "\"wildfire smoke\"" },
               "fiscal_years": [2024] },
  "results": [
    { "project_num": "1P20HL176204-01", "core_project_num": "P20HL176204",
      "title": "CLIMAte-related Exposures, Adaptation, and Health Equity (CLIMA) Center",
      "fiscal_year": 2024, "award_amount": 4107072, "activity_code": "P20", "agency_ic_admin": "NHLBI",
      "organization": "UNIVERSITY OF SOUTHERN CALIFORNIA", "org_state": "CA", "is_active": true,
      "reporter_url": "https://reporter.nih.gov/project-details/10980382", "…": "…" },
    { "project_num": "1P20MD019994-01", "title": "Equity and Climate Opportunities for Health (ECO-Health) Center",
      "award_amount": 4000468, "agency_ic_admin": "NIMHD", "…": "…" }
  ]
}
```

`request` echoes the exact criteria sent to RePORTER, which helps with debugging.

**2. Break down an institution's FY2024 funding (`summarize_awards`).**

```json
{ "criteria": { "org_names_exact_match": ["UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR"], "fiscal_years": [2024] },
  "group_by": ["admin_ic", "activity_code"], "top_n": 3 }
```

```json
{
  "meta": { "matching_records": 115, "analyzed_records": 115, "complete": true, "requests_made": 1,
            "note": "Subprojects excluded to avoid double-counting (set exclude_subprojects=false to include them)." },
  "totals": { "project_records": 115, "unique_core_projects": 109, "unique_organizations": 1, "unique_pis": 113,
              "total_award_amount": 75050626, "mean_award_amount": 652614, "median_award_amount": 373148,
              "records_without_amount": 0 },
  "groups": {
    "admin_ic": [
      { "key": "NCI", "label": "National Cancer Institute", "project_count": 23, "total_award_amount": 18120527, "share_of_funding": 0.2414 },
      { "key": "NIGMS", "label": "National Institute of General Medical Sciences", "project_count": 10, "total_award_amount": 10077674, "share_of_funding": 0.1343 },
      "…"
    ],
    "activity_code": [ { "key": "R01", "label": null, "project_count": 41, "total_award_amount": 17813472, "share_of_funding": 0.2374 }, "…" ]
  }
}
```

**3. Get a project and its funding history (`get_project`).**

```json
{ "project_number": "R33MH125126" }
```

```json
{
  "project": { "project_num": "5R33MH125126-05", "fiscal_year": 2025, "award_amount": 549610,
               "title": "Electroconvulsive therapy amplitude titration for improved clinical outcomes in late-life depression",
               "abstract": "Electroconvulsive therapy (ECT) stimulation parameter selection …",
               "funding": { "direct_cost": 375907, "indirect_cost": 173703, "mechanism_code": "RP", "cfda_code": "93.242", "…": "…" },
               "…": "…" },
  "fiscal_year_history": [
    { "fiscal_year": 2025, "project_num": "5R33MH125126-05", "appl_id": 11010854, "award_amount": 549610, "budget_start": "2025-02-01", "budget_end": "2027-01-31", "is_active": true },
    { "fiscal_year": 2024, "project_num": "5R33MH125126-04", "appl_id": 10771306, "award_amount": 688629, "budget_start": "2024-02-01", "budget_end": "2025-01-31", "is_active": false },
    { "fiscal_year": 2023, "project_num": "4R33MH125126-03", "appl_id": 10718292, "award_amount": 738068, "budget_start": "2023-02-01", "budget_end": "2024-01-31", "is_active": false }
  ],
  "notes": [ "\"R33MH125126\" matched 3 fiscal-year records; showing the most recent (FY 2025)." ]
}
```

**4. List a grant's publications with citation metrics (`get_publications`).**

```json
{ "criteria": { "core_project_nums": ["R01GM123456"] }, "pagination": { "limit": 2 }, "include_citation_metrics": true }
```

```json
{
  "meta": { "total": 17, "offset": 0, "limit": 2, "returned": 2, "has_more": true, "next_offset": 2,
            "unique_pmids_in_page": 2, "enriched": true },
  "publications": [
    { "pmid": 42274559, "title": "Characterization of Anti-Canine PD-1 Antibodies.", "journal": "Cells", "pub_year": 2026,
      "doi": "10.3390/cells15110966", "citation_metrics": { "citation_count": 0, "relative_citation_ratio": null, "…": "…" }, "…": "…" },
    { "pmid": 40951926, "core_project_nums": ["R01GM123456"], "appl_ids": [9988475],
      "pubmed_url": "https://pubmed.ncbi.nlm.nih.gov/40951926/",
      "title": "Pancreatic Cells Are Resistant to KRASQ61L Expression due to Hyperactive ERK/MAPK Signaling and Apoptosis Induction.",
      "journal": "Cancer research communications", "pub_year": 2025, "authors": ["Burge RA", "Bialousow L", "…"],
      "doi": "10.1158/2767-9764.CRC-25-0281", "pmcid": "PMC12541299",
      "citation_metrics": { "citation_count": 3, "relative_citation_ratio": 0.5322486935835199, "nih_percentile": 30.5, "…": "…" } }
  ]
}
```

## Resources and prompts

| Resource URI | Contents |
|---|---|
| `nih-reporter://guide/search` | Markdown search guide: key concepts (fiscal-year records, core numbers, subprojects), how each filter matches, and limits |
| `nih-reporter://reference/codes` | JSON code lists: funding mechanisms, award types, COVID response codes, sort fields, plus common agency and activity codes |

| Prompt | Arguments | Workflow |
|---|---|---|
| `investigator_portfolio` | `pi_name`, `organization` (optional) | `search_pis` → `summarize_awards` by year, activity code and institute → `get_project` with publications |
| `institution_funding_overview` | `organization`, `fiscal_year` | `summarize_awards` by institute, activity code, organization and PI → largest awards from `search_awards` |
| `research_topic_landscape` | `topic`, `fiscal_years` (optional, comma-separated) | `summarize_awards` over a text search → representative projects from `search_awards` |

## Configuration

Every setting is optional and comes from an environment variable. The server reads `./.env` (or the file named by `DOTENV_PATH`) at startup. See [`.env.example`](.env.example). For booleans, `false`, `0`, `no` and `off` mean false.

| Variable | Default | Description |
|---|---|---|
| `NIH_API_BASE_URL` | `https://api.reporter.nih.gov` | RePORTER API base URL |
| `NIH_API_TIMEOUT` | `60000` | Timeout per attempt in ms. |
| `NIH_API_MAX_RETRIES` | `3` | Retries for 429/502/503/504, timeouts and network errors (exponential back-off; `Retry-After` is honored) |
| `RATE_LIMIT_REQUESTS_PER_SECOND` | `1` | RePORTER request rate. NIH asks for no more than 1. |
| `RATE_LIMIT_BURST_CAPACITY` | `1` | Token-bucket burst size |
| `NCBI_ENRICHMENT_ENABLED` | `true` | Adds PubMed metadata to publications. iCite metrics stay available when this is off. |
| `NCBI_EUTILS_BASE_URL` | `https://eutils.ncbi.nlm.nih.gov/entrez/eutils` | E-utilities base URL |
| `NCBI_API_KEY` | unset | Optional NCBI key. It raises the PubMed request rate from about 2.5/s to 9/s. |
| `NCBI_EMAIL` | unset | Optional contact email for NCBI. It is sent only if you set it. |
| `NCBI_TIMEOUT` | `30000` | PubMed and iCite timeout in ms |
| `CACHE_ENABLED` | `true` | In-memory LRU caches: one for RePORTER responses, one for per-PMID PubMed and iCite data |
| `CACHE_TTL` | `3600000` | Cache lifetime in ms (1 hour) |
| `CACHE_MAX_SIZE` | `500` | Maximum number of cached RePORTER responses |
| `CACHE_MAX_BYTES` | `50000000` | Approximate memory cap for cached RePORTER responses (JSON bytes) |
| `CACHE_PMID_MAX_SIZE` | `10000` | Maximum per-PMID PubMed / iCite cache entries |
| `MCP_TRANSPORT` | stdio | Set to `http` to start HTTP mode, same as `--http` |
| `MCP_HTTP_PORT` | `3000` | HTTP port (`--port` overrides it) |
| `MCP_HTTP_HOST` | `127.0.0.1` | HTTP bind address (`--host` overrides it) |
| `MCP_HTTP_ALLOWED_ORIGINS` | none | Extra browser origins allowed to call `/mcp`, comma-separated (localhost origins are always allowed) |
| `MCP_HTTP_ALLOWED_HOSTS` | none | `Host` header allow-list, comma-separated. Set it when binding to a non-localhost address. |
| `MCP_HTTP_SESSION_TTL_MS` | `1800000` | Idle time after which an HTTP session is closed |
| `MCP_HTTP_MAX_SESSIONS` | `100` | Maximum open HTTP sessions; new ones get 503 |
| `DOTENV_PATH` | `.env` | Env file to load, resolved against the working directory |

## How NIH API quirks are handled

The RePORTER API often fails *silently*: a bad filter is dropped and the whole database (about 3 million projects) comes back. The server guards against each trap found by live probing. The full notes are in [docs/API_NOTES.md](docs/API_NOTES.md), and the raw research is in [docs/research/](docs/research/).

- **Strict schemas:** unknown keys, empty arrays and empty criteria are rejected before any request is sent.
- **Text search:** `search_field` is always sent (without it the search is ignored), and the operator defaults to AND (the API defaults to OR).
- **Amount ranges:** both bounds are always sent, because a one-sided range is ignored.
- **Agency matching:** an `agency_match` enum replaces the raw `is_agency_admin`/`is_agency_funding` flags. Setting both to false drops the agency filter.
- **Case and format:** states, districts and activity codes are uppercased and validated. Names written "Last, First" are split into first and last name, because a comma in `any_name` matches nothing. `to_date` is made inclusive of the whole day.
- **Sorting:** only sort fields that were verified are allowed. Most others return HTTP 500.
- **Result windows:** requests past 15,000 projects or 10,000 publication rows are rejected up front with advice to narrow the search.
- **Retries:** transient errors are retried, but HTTP 500 is not, because RePORTER uses it for deterministic request errors. HTML-escaped error messages are decoded.
- **Publications:** only `core_project_nums` and `pmids` are sent. Full project numbers and appl_ids are converted to core numbers first, rows are sorted by PMID for stable paging and merged per PMID, then enriched from PubMed and iCite. iCite results are filtered to the PMIDs that were requested.
- **Funding totals:** subprojects are excluded from `summarize_awards` by default and not double-counted in `search_pis`, because their amounts are already part of the parent award.
- **RePORTER links:** `reporter_search_url` is built from `search_id`, because the API's own URL is malformed.

## Development and testing

Running the server needs Node 20.12+, but the dev tooling needs **Node 22.13+ or 24+**: Vitest 5 declares `^22.12 || ^24 || >=26` and ESLint 10 `^20.19 || ^22.13 || >=24`. `.nvmrc` pins 22.

```bash
npm install
npm test               # unit + protocol + e2e tests (mocked HTTP, no network)
npm run test:unit      # unit tests only
npm run test:protocol  # MCP protocol and end-to-end tests
npm run test:live      # live tests against the real APIs (NIH_LIVE=1, serial, rate-limited)
npm run test:coverage  # coverage (thresholds: 85% lines/functions/statements, 75% branches)
npm run lint           # ESLint
npm run format         # Prettier
npm run dev            # restart on file changes
npm run inspect        # MCP Inspector
npm run docs:build     # build the docs site into _site/ (strict link checks)
npm run docs:check     # check the docs bundle without writing anything
```

Live tests send real requests to NIH. Run them sparingly; NIH asks for large jobs to run on weekends or between 9 PM and 5 AM Eastern. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CLAUDE.md](CLAUDE.md) for architecture notes and how to add a tool.

## Project structure

```
nih-reporter-mcp/
├── src/
│   ├── index.js              # Entry point: CLI flags, .env loading, stdio / HTTP transports
│   ├── server.js             # createServer(): registers tools, resources, prompts; createClients()
│   ├── config.js             # Environment variables → config object
│   ├── resources.js          # nih-reporter://guide/search and nih-reporter://reference/codes
│   ├── prompts.js            # Prompt templates
│   ├── api/
│   │   ├── http.js           # fetch wrapper: timeouts, retries, error mapping
│   │   ├── reporter-client.js  # RePORTER /v2/projects/search and /v2/publications/search
│   │   ├── pubmed-client.js  # NCBI ESummary enrichment
│   │   ├── icite-client.js   # NIH iCite citation metrics
│   │   ├── publications.js   # Publication lookup pipeline (RePORTER → PubMed → iCite)
│   │   └── transformers.js   # Raw records → compact summaries and details
│   ├── schemas/
│   │   ├── common.js         # Shared zod pieces, pagination, toolResult()
│   │   ├── criteria.js       # Project criteria schema + translation to the RePORTER request body
│   │   └── outputs.js        # Output schemas for every tool
│   ├── tools/                # One file per tool: search-awards, summarize-awards,
│   │                         # get-project, search-pis, get-publications
│   └── utils/                # cache.js (LRU+TTL), rate-limiter.js (token bucket), errors.js
├── tests/                    # unit/, protocol/, e2e/, live/ (NIH_LIVE=1 only), fixtures/
├── docs/                     # OKF v0.3 bundle, published to GitHub Pages
│   ├── index.md  log.md      # Bundle root (okf_version, title, license) and history
│   ├── TOOLS.md              # Tool, resource and prompt overview
│   ├── tools/                # One page per tool, plus conventions, criteria, resources, prompts
│   ├── guides/               # Getting started and MCP client configuration
│   ├── API_NOTES.md          # RePORTER / PubMed / iCite behavior notes and how the server handles it
│   ├── research/             # Live API probe reports and the RePORTER OpenAPI spec
│   └── archive/v1/           # 1.x documentation (deprecated, historical)
├── scripts/docs-site/        # OKF-aware static site generator for docs/
├── .env.example  .mcp.json.example  mcp.json
├── CHANGELOG.md  CLAUDE.md  CONTRIBUTING.md  LICENSE
├── package.json  vitest.config.js  eslint.config.js
```

## Data source and usage policy

The data comes from [NIH RePORTER](https://reporter.nih.gov/) through the [RePORTER API v2](https://api.reporter.nih.gov/). Publication metadata comes from [PubMed](https://pubmed.ncbi.nlm.nih.gov/) through NCBI E-utilities, and citation metrics come from [NIH iCite](https://icite.od.nih.gov/). This project is not affiliated with or endorsed by NIH or NCBI.

NIH's usage policy for the RePORTER API asks clients to:

- make **no more than one request per second**. This server enforces that by default; don't raise `RATE_LIMIT_REQUESTS_PER_SECOND`.
- run **large jobs on weekends or between 9 PM and 5 AM Eastern time**. A large `summarize_awards` run (up to 20 requests) or a big `search_pis` scan counts as a large job.

NIH may block IP addresses that don't follow the policy. RePORTER data is refreshed weekly.

## License

[MIT](LICENSE) © Tyson L. Swetnam
