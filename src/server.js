/**
 * MCP server assembly.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadConfig } from './config.js';
import { ReporterClient } from './api/reporter-client.js';
import { PubMedClient } from './api/pubmed-client.js';
import { ICiteClient } from './api/icite-client.js';
import { ResponseCache } from './utils/cache.js';
import { createSearchAwardsTool } from './tools/search-awards.js';
import { createGetProjectTool } from './tools/get-project.js';
import { createSearchPIsTool } from './tools/search-pis.js';
import { createGetPublicationsTool } from './tools/get-publications.js';
import { createSummarizeAwardsTool } from './tools/summarize-awards.js';
import { registerResources } from './resources.js';
import { registerPrompts } from './prompts.js';

export const INSTRUCTIONS = `Tools for NIH RePORTER, the database of federally funded biomedical research projects (NIH, AHRQ, CDC, FDA, HRSA, SAMHSA, VA).
- search_awards: find projects with filters (text, PI, organization, state, fiscal year, institute, activity code, amount, dates...).
- summarize_awards: funding totals and breakdowns for the same filters.
- get_project: full details and year-by-year history for one project number; optional subprojects and publications.
- search_pis: find investigators and summarize their portfolios.
- get_publications: PubMed publications linked to projects (by core project number or PMID).
Each project record is one fiscal year of a grant; core project numbers (e.g. R01GM123456) group the years.
Read the resource nih-reporter://guide/search for matching rules and limits.`;

/**
 * Create the shared API clients (one rate limiter per API and the caches, per process).
 * @param {ReturnType<typeof loadConfig>} config
 * @param {object} [overrides] - Injectable fetch/sleep/clients for tests
 */
export function createClients(config = loadConfig(), overrides = {}) {
  // Separate caches: per-PMID enrichment entries must not evict RePORTER responses.
  const cache = overrides.cache ?? new ResponseCache(config.cache);
  const pmidCache =
    overrides.pmidCache ??
    overrides.cache ??
    new ResponseCache({ enabled: config.cache.enabled, ttlMs: config.cache.ttlMs, maxEntries: config.cache.pmidMaxEntries });
  const reporter =
    overrides.reporter ??
    new ReporterClient({
      ...config.reporter,
      cache,
      fetch: overrides.fetch,
      sleep: overrides.sleep,
      rateLimiter: overrides.rateLimiter,
    });
  const pubmed = config.ncbi.enabled
    ? overrides.pubmed ??
      new PubMedClient({
        baseURL: config.ncbi.baseURL,
        apiKey: config.ncbi.apiKey,
        email: config.ncbi.email,
        tool: config.ncbi.tool,
        timeoutMs: config.ncbi.timeoutMs,
        cache: pmidCache,
        fetch: overrides.fetch,
        sleep: overrides.sleep,
        rateLimiter: overrides.rateLimiter,
      })
    : undefined;
  const icite =
    overrides.icite ??
    new ICiteClient({ cache: pmidCache, fetch: overrides.fetch, sleep: overrides.sleep, rateLimiter: overrides.rateLimiter, timeoutMs: config.ncbi.timeoutMs });
  return { cache, pmidCache, reporter, pubmed, icite };
}

/**
 * Build an McpServer with all tools, resources and prompts registered.
 * @param {ReturnType<typeof loadConfig>} [config]
 * @param {ReturnType<typeof createClients>} [clients]
 */
export function createServer(config = loadConfig(), clients = createClients(config)) {
  const server = new McpServer(
    { name: config.server.name, version: config.server.version, title: 'NIH RePORTER' },
    { instructions: INSTRUCTIONS, capabilities: { logging: {} } },
  );

  const tools = [
    createSearchAwardsTool(clients),
    createSummarizeAwardsTool(clients),
    createGetProjectTool(clients),
    createSearchPIsTool(clients),
    createGetPublicationsTool(clients),
  ];
  for (const tool of tools) server.registerTool(tool.name, tool.config, tool.handler);

  registerResources(server);
  registerPrompts(server);
  return server;
}
