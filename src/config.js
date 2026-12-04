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

/** Positive number (or integer) with fallback for invalid / non-positive values. */
const pos = (value, fallback, { integer = false } = {}) => {
  let n = num(value, fallback);
  if (integer) n = Math.round(n);
  return n > 0 ? n : fallback;
};

const bool = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  return !['false', '0', 'no', 'off'].includes(String(value).trim().toLowerCase());
};

/** Comma-separated list -> trimmed non-empty strings. */
const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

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
      timeoutMs: pos(env.NIH_API_TIMEOUT, 60_000, { integer: true }),
      maxRetries: Math.max(0, Math.round(num(env.NIH_API_MAX_RETRIES, 3))),
      // NIH asks clients to make no more than one request per second.
      requestsPerSecond: pos(env.RATE_LIMIT_REQUESTS_PER_SECOND, 1),
      burstCapacity: Math.max(1, pos(env.RATE_LIMIT_BURST_CAPACITY, 1, { integer: true })),
    },
    ncbi: {
      enabled: bool(env.NCBI_ENRICHMENT_ENABLED, true),
      baseURL: (env.NCBI_EUTILS_BASE_URL || 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils').replace(/\/+$/, ''),
      // Optional NCBI API key raises the limit from 3 to 10 requests/second.
      apiKey: env.NCBI_API_KEY || undefined,
      // Optional contact email for NCBI. Never sent unless explicitly configured.
      email: env.NCBI_EMAIL || undefined,
      tool: 'nih-reporter-mcp',
      timeoutMs: pos(env.NCBI_TIMEOUT, 30_000, { integer: true }),
    },
    cache: {
      enabled: bool(env.CACHE_ENABLED, true),
      ttlMs: Math.max(0, Math.round(num(env.CACHE_TTL, 3_600_000))),
      maxEntries: Math.max(0, Math.floor(num(env.CACHE_MAX_SIZE, 500))),
      // Approximate memory cap for cached RePORTER responses (JSON bytes).
      maxBytes: pos(env.CACHE_MAX_BYTES, 50_000_000, { integer: true }),
      // Per-PMID PubMed / iCite entries are small; keep many in their own cache.
      pmidMaxEntries: Math.max(0, Math.floor(num(env.CACHE_PMID_MAX_SIZE, 10_000))),
    },
    http: {
      port: pos(env.MCP_HTTP_PORT, 3000, { integer: true }),
      host: env.MCP_HTTP_HOST || '127.0.0.1',
      // Extra browser origins allowed to call /mcp (localhost origins are always allowed).
      allowedOrigins: list(env.MCP_HTTP_ALLOWED_ORIGINS),
      // Host header allow-list; required for Host validation on non-localhost binds.
      allowedHosts: list(env.MCP_HTTP_ALLOWED_HOSTS),
      sessionTtlMs: pos(env.MCP_HTTP_SESSION_TTL_MS, 1_800_000, { integer: true }),
      maxSessions: pos(env.MCP_HTTP_MAX_SESSIONS, 100, { integer: true }),
    },
  };
}
