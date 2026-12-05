/**
 * NIH RePORTER API v2 client.
 *
 * Only two endpoints exist: POST /v2/projects/search and
 * POST /v2/publications/search. There is no GET-by-id endpoint, so project
 * lookups are searches on `project_nums` / `appl_ids`.
 */
import { HttpClient } from './http.js';
import { TokenBucket } from '../utils/rate-limiter.js';
import { ResponseCache } from '../utils/cache.js';
import { NIHReporterError, ErrorCodes } from '../utils/errors.js';

export const LIMITS = Object.freeze({
  MAX_LIMIT: 500,
  // offset + limit must stay within the first 15,000 records of a result set.
  PROJECT_MAX_RESULT_WINDOW: 15_000,
  PUBLICATION_MAX_RESULT_WINDOW: 10_000,
  // Past ~10,000 records RePORTER's latency explodes for SMALL pages
  // (offset 9999/limit 1 took minutes or never answered) while full 500-record
  // pages stay fast. Deep small-page requests are widened to 500 and sliced.
  DEEP_OFFSET: 9_000,
});

export class ReporterClient {
  /**
   * @param {object} [options]
   * @param {string} [options.baseURL]
   * @param {number} [options.timeoutMs]
   * @param {number} [options.maxRetries]
   * @param {number} [options.requestsPerSecond]
   * @param {number} [options.burstCapacity]
   * @param {ResponseCache} [options.cache]
   * @param {typeof fetch} [options.fetch]
   * @param {(ms:number)=>Promise<void>} [options.sleep]
   * @param {{acquire: (signal?: AbortSignal) => Promise<void>}} [options.rateLimiter]
   */
  constructor({
    baseURL = 'https://api.reporter.nih.gov',
    timeoutMs = 30_000,
    maxRetries = 3,
    requestsPerSecond = 1,
    burstCapacity = 1,
    cache = new ResponseCache({ enabled: false }),
    fetch,
    sleep,
    rateLimiter,
  } = {}) {
    this.baseURL = baseURL.replace(/\/+$/, '');
    this.cache = cache;
    this.rateLimiter = rateLimiter || new TokenBucket(burstCapacity, requestsPerSecond);
    this.http = new HttpClient({
      service: 'NIH RePORTER API',
      timeoutMs,
      maxRetries,
      rateLimiter: this.rateLimiter,
      fetch,
      sleep,
    });
  }

  /**
   * POST /v2/projects/search
   * @param {object} body - Full request body ({criteria, offset, limit, sort_field, ...})
   * @param {{signal?: AbortSignal}} [options]
   */
  async searchProjects(body, options = {}) {
    checkWindow(body, LIMITS.PROJECT_MAX_RESULT_WINDOW, 'project');
    return this.paged('/v2/projects/search', body, options);
  }

  /**
   * POST /v2/publications/search
   * @param {object} body - Full request body ({criteria, offset, limit, sort_field, ...})
   * @param {{signal?: AbortSignal}} [options]
   */
  async searchPublications(body, options = {}) {
    checkWindow(body, LIMITS.PUBLICATION_MAX_RESULT_WINDOW, 'publication');
    return this.paged('/v2/publications/search', body, options);
  }

  async paged(path, body, options) {
    const offset = body.offset ?? 0;
    const limit = body.limit ?? 50;
    if (offset < LIMITS.DEEP_OFFSET || limit >= LIMITS.MAX_LIMIT) return this.post(path, body, options);
    const data = await this.post(path, { ...body, limit: LIMITS.MAX_LIMIT }, options);
    return { ...data, meta: { ...data.meta, limit }, results: data.results.slice(0, limit) };
  }

  async post(path, body, { signal } = {}) {
    const key = ResponseCache.key(path, body);
    return this.cache.wrap(key, async () => {
      const data = await this.http.request(`${this.baseURL}${path}`, { json: body, signal });
      if (!data || typeof data !== 'object' || !Array.isArray(data.results)) {
        throw new NIHReporterError(ErrorCodes.API_ERROR, 'NIH RePORTER API returned an unexpected response shape', {
          path,
          received: typeof data === 'string' ? data.slice(0, 500) : typeof data,
        });
      }
      return data;
    }, { signal, cancelledError: () => this.http.cancelled(`${this.baseURL}${path}`, { method: 'POST' }) });
  }
}

function checkWindow(body, maxWindow, kind) {
  const offset = body.offset ?? 0;
  const limit = body.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.MAX_LIMIT) {
    throw new NIHReporterError(ErrorCodes.INVALID_PARAMS, `limit must be an integer between 1 and ${LIMITS.MAX_LIMIT}`, { limit });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new NIHReporterError(ErrorCodes.INVALID_PARAMS, 'offset must be a non-negative integer', { offset });
  }
  if (offset + limit > maxWindow) {
    throw new NIHReporterError(
      ErrorCodes.INVALID_PARAMS,
      `NIH RePORTER only pages through the first ${maxWindow.toLocaleString('en-US')} ${kind} records of a query ` +
        `(offset + limit = ${offset + limit}). Narrow the search criteria instead of paging further.`,
      { offset, limit, maxResultWindow: maxWindow },
    );
  }
}
