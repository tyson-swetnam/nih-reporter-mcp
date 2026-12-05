/**
 * Minimal JSON-over-HTTP helper built on the global `fetch`.
 *
 * - Per-attempt timeout via AbortSignal
 * - Optional rate limiter (anything with an `acquire(): Promise<void>`)
 * - Exponential back-off retry for transient failures only:
 *   429, 502, 503, 504, timeouts and network errors.
 *   HTTP 500 is NOT retried: NIH RePORTER returns 500 for deterministic
 *   request problems (e.g. an unsupported sort field), so retrying only
 *   delays the error.
 */
import { NIHReporterError, ErrorCodes } from '../utils/errors.js';

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 30_000;

/** setTimeout-based sleep that rejects early if `signal` aborts. */
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function parseRetryAfter(header) {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

async function readBody(response) {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  }
}

const ENTITIES = { '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/** NIH RePORTER HTML-escapes its error strings. */
export function unescapeHtml(text) {
  return String(text).replace(/&(?:quot|#39|apos|lt|gt|amp);/g, (m) => ENTITIES[m]);
}

/** RePORTER errors are either ["msg", ...] or {"message": "..."}. */
export function summarizeErrorBody(body) {
  if (body === undefined || body === null || body === '') return undefined;
  let text;
  if (typeof body === 'string') text = body;
  else if (Array.isArray(body)) text = body.map((e) => (typeof e === 'string' ? e : e?.message ?? JSON.stringify(e))).join('; ');
  else text = body.message || body.title || body.error || JSON.stringify(body);
  text = unescapeHtml(text);
  return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}

export class HttpClient {
  /**
   * @param {object} options
   * @param {string} options.service - Label used in error messages (e.g. "NIH RePORTER")
   * @param {number} [options.timeoutMs=30000]
   * @param {number} [options.maxRetries=3] - Retries after the first attempt
   * @param {number} [options.retryBaseMs=1000]
   * @param {{acquire: () => Promise<void>}} [options.rateLimiter]
   * @param {typeof fetch} [options.fetch] - Injectable fetch (tests)
   * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.sleep] - Injectable sleep (tests)
   * @param {Record<string,string>} [options.headers]
   */
  constructor({
    service,
    timeoutMs = 30_000,
    maxRetries = 3,
    retryBaseMs = 1000,
    rateLimiter,
    fetch: fetchImpl,
    sleep: sleepImpl,
    headers = {},
  }) {
    this.service = service;
    this.timeoutMs = timeoutMs;
    this.maxRetries = Math.max(0, maxRetries);
    this.retryBaseMs = retryBaseMs;
    this.rateLimiter = rateLimiter;
    this.fetch = fetchImpl || ((...args) => globalThis.fetch(...args));
    this.sleep = sleepImpl || sleep;
    this.headers = { Accept: 'application/json', ...headers };
  }

  /**
   * Perform a request and return the parsed JSON body.
   *
   * @param {string} url
   * @param {object} [options]
   * @param {'GET'|'POST'} [options.method]
   * @param {unknown} [options.json] - JSON request body (implies POST)
   * @param {string|URLSearchParams} [options.form] - urlencoded body (implies POST)
   * @param {AbortSignal} [options.signal] - Caller cancellation
   */
  async request(url, { method, json, form, signal } = {}) {
    const init = { method: method || (json !== undefined || form !== undefined ? 'POST' : 'GET'), headers: { ...this.headers } };
    if (json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form !== undefined) {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      init.body = String(form);
    }

    let attempt = 0;
    for (;;) {
      try {
        return await this.attempt(url, init, signal);
      } catch (error) {
        const canRetry = error instanceof NIHReporterError && error.retryable && attempt < this.maxRetries && !signal?.aborted;
        if (!canRetry) throw error;
        const backoff = this.retryBaseMs * 2 ** attempt;
        const delay = Math.min(MAX_RETRY_AFTER_MS, Math.max(backoff, error.retryAfterMs ?? 0));
        attempt += 1;
        try {
          await this.sleep(delay, signal);
        } catch {
          throw this.cancelled(url, init);
        }
      }
    }
  }

  cancelled(url, init) {
    return new NIHReporterError(ErrorCodes.API_ERROR, `${this.service} request was cancelled`, {
      service: this.service,
      method: init.method,
      url: redact(url),
    });
  }

  async attempt(url, init, callerSignal) {
    if (callerSignal?.aborted) throw this.cancelled(url, init);
    if (this.rateLimiter) {
      try {
        await this.rateLimiter.acquire(callerSignal);
      } catch (error) {
        if (callerSignal?.aborted) throw this.cancelled(url, init);
        throw error;
      }
    }

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
    const context = { service: this.service, method: init.method, url: redact(url) };

    const classify = (error, phase) => {
      if (callerSignal?.aborted) {
        return new NIHReporterError(ErrorCodes.API_ERROR, `${this.service} request was cancelled`, context);
      }
      if (timeoutSignal.aborted || error?.name === 'TimeoutError') {
        return new NIHReporterError(
          ErrorCodes.TIMEOUT,
          `${this.service} did not respond within ${this.timeoutMs} ms`,
          { ...context, phase },
          { retryable: true },
        );
      }
      return new NIHReporterError(
        ErrorCodes.NETWORK_ERROR,
        `Network error ${phase === 'body' ? 'reading the response from' : 'contacting'} ${this.service}: ${error?.cause?.code || error?.message || error}`,
        { ...context, phase },
        { retryable: true },
      );
    };

    let response;
    try {
      response = await this.fetch(url, { ...init, signal });
    } catch (error) {
      throw classify(error, 'connect');
    }

    // The timeout also covers reading the body; a stalled or dropped body
    // must be classified (and retried) like a failed connection.
    let body;
    try {
      body = await readBody(response);
    } catch (error) {
      throw classify(error, 'body');
    }
    if (response.ok) return body;

    const status = response.status;
    const detail = summarizeErrorBody(body);
    if (status === 429) {
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      throw new NIHReporterError(
        ErrorCodes.RATE_LIMIT,
        `${this.service} rate limit exceeded (HTTP 429). Slow down and retry later.`,
        { ...context, detail },
        { retryable: true, status, retryAfterMs },
      );
    }
    if (status === 404) {
      throw new NIHReporterError(ErrorCodes.NOT_FOUND, `${this.service} resource not found (HTTP 404)`, { ...context, detail }, { status });
    }
    if (status >= 400 && status < 500) {
      throw new NIHReporterError(
        ErrorCodes.INVALID_PARAMS,
        `${this.service} rejected the request (HTTP ${status})${detail ? `: ${detail}` : ''}`,
        { ...context, detail },
        { status },
      );
    }
    throw new NIHReporterError(
      ErrorCodes.API_ERROR,
      `${this.service} server error (HTTP ${status})${detail ? `: ${detail}` : ''}`,
      { ...context, detail },
      { status, retryable: RETRYABLE_STATUS.has(status) },
    );
  }
}

/** Remove credentials (api_key, email) from URLs before they appear in errors. */
export function redact(url) {
  return String(url).replace(/([?&](?:api_key|email)=)[^&]*/gi, '$1[redacted]');
}
