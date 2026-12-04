/**
 * Runtime configuration.
 *
 * All settings come from environment variables (optionally loaded from a
 * `.env` file by the entry point). Every value has a safe default so the
 * server runs with zero configuration.
 */

const num = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  return !['false', '0', 'no', 'off'].includes(String(value).trim().toLowerCase());
};

export const SERVER_NAME = 'nih-reporter-mcp';
export const SERVER_VERSION = '2.0.0';

/**
 * Build a config object from an environment map.
 *
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env = process.env) {
  return {
    server: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    reporter: {
      baseURL: (env.NIH_API_BASE_URL || 'https://api.reporter.nih.gov').replace(/\/+$/, ''),
      timeoutMs: num(env.NIH_API_TIMEOUT, 60_000),
      maxRetries: num(env.NIH_API_MAX_RETRIES, 3),
      // NIH asks clients to make no more than one request per second.
      requestsPerSecond: num(env.RATE_LIMIT_REQUESTS_PER_SECOND, 1),
      burstCapacity: num(env.RATE_LIMIT_BURST_CAPACITY, 1),
    },
    ncbi: {
      enabled: bool(env.NCBI_ENRICHMENT_ENABLED, true),
      baseURL: (env.NCBI_EUTILS_BASE_URL || 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils').replace(/\/+$/, ''),
      // Optional NCBI API key raises the limit from 3 to 10 requests/second.
      apiKey: env.NCBI_API_KEY || undefined,
      // Optional contact email for NCBI. Never sent unless explicitly configured.
      email: env.NCBI_EMAIL || undefined,
      tool: 'nih-reporter-mcp',
      timeoutMs: num(env.NCBI_TIMEOUT, 30_000),
    },
    cache: {
      enabled: bool(env.CACHE_ENABLED, true),
      ttlMs: num(env.CACHE_TTL, 3_600_000),
      maxEntries: num(env.CACHE_MAX_SIZE, 500),
    },
    http: {
      port: num(env.MCP_HTTP_PORT, 3000),
      host: env.MCP_HTTP_HOST || '127.0.0.1',
    },
  };
}
