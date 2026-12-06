# Contributing to the NIH RePORTER MCP Server

Thanks for your interest in improving this project. Bug reports, documentation fixes, tests and new features are all welcome.

## Code of conduct

Be respectful, constructive and patient. Assume good intent, welcome newcomers, and keep feedback focused on the work.

## Getting started

**Prerequisites:** Node.js **22.13 or newer** (or 24+; `.nvmrc` pins 22), npm and Git. The server itself runs on Node 20.12+, but the dev tooling doesn't: Vitest 5 requires `^22.12 || ^24 || >=26` and ESLint 10 requires `^20.19 || ^22.13 || >=24`. Some familiarity with the [Model Context Protocol](https://modelcontextprotocol.io) helps but isn't required.

```bash
# Fork on GitHub, then:
git clone https://github.com/<your-username>/nih-reporter-mcp.git
cd nih-reporter-mcp
git remote add upstream https://github.com/tyson-swetnam/nih-reporter-mcp.git
npm install
cp .env.example .env   # optional; every setting has a default
npm test               # should pass with no network access
npm run inspect        # try the tools interactively in the MCP Inspector
```

Look for issues labeled `good first issue` or `help wanted` in the [issue tracker](https://github.com/tyson-swetnam/nih-reporter-mcp/issues).

## Project layout

```
src/
├── index.js        # CLI entry: .env loading, stdio / HTTP (--http) transports
├── server.js       # createClients() + createServer(): registers tools, resources, prompts
├── config.js       # every environment variable and its default
├── resources.js    # nih-reporter://guide/search, nih-reporter://reference/codes
├── prompts.js      # prompt templates
├── api/            # http.js, reporter-client.js, pubmed-client.js, icite-client.js,
│                   # publications.js, transformers.js
├── schemas/        # common.js, criteria.js (project filters → RePORTER body), outputs.js
├── tools/          # one file per tool
└── utils/          # cache.js, rate-limiter.js, errors.js
tests/
├── unit/           # pure functions and modules, mocked fetch
├── protocol/       # full MCP client ↔ server over an in-memory transport
├── e2e/            # the real server process over stdio and --http, against a local fake RePORTER server
├── live/           # real API calls, only run with NIH_LIVE=1
└── fixtures/       # responses captured from the live APIs
docs/               # OKF v0.3 bundle: TOOLS.md, tools/, guides/, API_NOTES.md, research/, archive/v1/
scripts/docs-site/  # static site generator that publishes docs/ to GitHub Pages
```

[CLAUDE.md](CLAUDE.md) has a deeper architecture walkthrough and the list of RePORTER API gotchas. Read the gotchas before you change anything in `src/schemas/` or `src/api/`.

## Development workflow

1. Create a branch from an up-to-date `main`: `git checkout -b fix/short-description`.
2. Make focused changes. Keep each pull request about one thing.
3. Add or update tests, then run `npm test` and `npm run lint`.
4. Update the docs if behavior changed: `README.md`, the matching page under `docs/tools/` (or `docs/guides/`, `docs/API_NOTES.md`), and `CHANGELOG.md` (under an `Unreleased` heading). See [Documentation](#documentation).
5. Commit (see [Commit messages](#commit-messages)), push to your fork, and open a pull request.

## Documentation

`docs/` is an [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) (OKF) v0.3 bundle. `scripts/docs-site/` renders it to https://tyson-swetnam.github.io/nih-reporter-mcp/ when changes reach `main` (`.github/workflows/docs.yml`).

- Every page except `index.md` and `log.md` is a *concept*: Markdown with YAML frontmatter that has at least `type`, plus `title`, `description` and `tags`. Copy the frontmatter of a neighboring page.
- Cite claims with footnotes whose labels match a `sources[].id` in the frontmatter, for example `...returns HTTP 500.[^api-notes]`.
- When you change a page's content, update `generated.at` (or `generated.by` if someone else wrote it). Leave `verified` alone unless you actually checked the page against its sources; a person who did can add `verified: [{ by: "human:<github-login>", at: "<now>" }]`.
- To move a page, keep a short concept at the old path with `status: deprecated` and `superseded_by: /new/path.md`.
- Each directory's `index.md` lists its pages as `* [Title](path.md) - description`. Add a dated entry to `docs/log.md` for notable changes.

Check your changes with `npm run docs:check` (broken links, anchors and footnote labels), and preview them with `npm run docs:build` followed by `python3 -m http.server -d _site`. CI also runs the official OKF validator in strict mode.

## Testing

The tests use [Vitest](https://vitest.dev/).

| Command | What it runs |
|---|---|
| `npm test` | Unit, protocol and e2e tests. Network calls are mocked, so the run is fast and safe in CI. |
| `npm run test:unit` | `tests/unit` only |
| `npm run test:protocol` | `tests/protocol` and `tests/e2e` |
| `npm run test:watch` | Watch mode |
| `npm run test:coverage` | v8 coverage report. Thresholds: 85% lines, functions and statements; 75% branches. |
| `npm run test:live` | `tests/live` against the real NIH RePORTER, PubMed and iCite APIs (`NIH_LIVE=1`). Runs serially at about 1 request per second. |
| `npx vitest run tests/unit/criteria.test.js` | A single file |

Guidelines:

- **Inject a mocked `fetch`; never hit the network in `npm test`.** `createClients(config, { fetch, sleep, rateLimiter })` accepts a mocked `fetch`, a no-op `sleep` and a pass-through rate limiter. You can also pass whole `reporter`, `pubmed` or `icite` clients.
- **Base mocks on the real response shapes** in `tests/fixtures/`. Many past bugs came from field names that the API never returns.
- **Live tests are for verifying API behavior, not for routine runs.** NIH asks for at most 1 request per second, with large jobs on weekends or between 9 PM and 5 AM Eastern. Keep live tests small.
- **Check the request body when you change a criterion.** Assert on the exact body sent to RePORTER, not just the output. The API often ignores bad input silently instead of returning an error.

## Code style

- ES modules, plain JavaScript (no build step), with JSDoc for public functions.
- `npm run lint` (ESLint 10 flat config) must pass. `npm run format` applies Prettier.
- Never write to **stdout** from server code. In stdio mode stdout carries the JSON-RPC stream, so use `console.error` for diagnostics.
- **Input schemas:** use zod objects with `.strict()`. Reuse the helpers in `src/schemas/common.js` and `src/schemas/criteria.js`.
- **Tool results:**
  - Return results with `toolResult()`, and declare an `outputSchema` in `src/schemas/outputs.js`.
  - Catch errors and return `toolErrorResult(error)`. Throw `NIHReporterError` with an `ErrorCodes` value for expected failures.
- **API access:** go through the API clients so that rate limiting, caching and retries apply. Don't call `fetch` directly.
- **Configuration:** add new environment variables to `src/config.js`, `.env.example`, the README configuration table and `mcp.json`.

## Adding a tool or filter

The step-by-step pattern is under "How to Add a Tool" in [CLAUDE.md](CLAUDE.md). In short:

1. Create `src/tools/<name>.js` exporting `create<Name>Tool(clients)`, which returns `{ name, config: { title, description, inputSchema, outputSchema, annotations }, handler }`.
2. Register it in `createServer()` in `src/server.js`, and mention it in `INSTRUCTIONS`.
3. Add unit and protocol tests, then update `README.md`, `CHANGELOG.md` and `mcp.json`, and document the tool in the docs bundle: a new `docs/tools/<name>.md` concept, an entry in `docs/tools/index.md`, a row in the `docs/TOOLS.md` table, and a dated line in `docs/log.md`.

For a new RePORTER criterion, first confirm its behavior against the live API. Check that it is honored rather than silently ignored, whether it is case-sensitive, and whether it uses substring or exact matching. Record what you find in `docs/API_NOTES.md`. Then add it to `projectCriteriaShape` and `buildProjectCriteria()` in `src/schemas/criteria.js`.

## Commit messages

Use a conventional type prefix with a short summary, followed by a detailed body:

```
<type>: <brief summary, 50 chars or less>

Detailed changes:
- <specific change>

Files modified:
- path/to/file.js: <what changed>

Rationale:
<why>

Impact:
<breaking changes, new dependencies, or "none">
```

The types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore` and `ci`. Mark breaking changes with `!` (for example `feat!: ...`).

## Pull requests

Before you open a pull request, make sure that:

- `npm test` and `npm run lint` pass, and coverage thresholds still hold (`npm run test:coverage`).
- New behavior has tests, and the docs and `CHANGELOG.md` are updated.
- No secrets, `.env` files or personal data are committed.

In the description, explain what changed and why. Link related issues, and note any API behavior you verified live.

## Reporting issues

- **Bugs:** include the tool name, the exact arguments, the actual and expected result, your Node.js version and your MCP client. The `request` field in the results of `search_awards`, `summarize_awards`, `search_pis` and `get_publications` shows the exact criteria sent to RePORTER, so include it.
- **Feature requests:** describe the use case and an example query.
- **Security vulnerabilities:** don't open a public issue. Use GitHub's private vulnerability reporting (the repository's **Security** tab, "Report a vulnerability").

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
