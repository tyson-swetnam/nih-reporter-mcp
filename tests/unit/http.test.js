import { describe, it, expect, vi, afterEach } from 'vitest';
import { HttpClient, redact, unescapeHtml, summarizeErrorBody } from '../../src/api/http.js';
import { NIHReporterError, ErrorCodes } from '../../src/utils/errors.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const URL_ = 'https://api.reporter.nih.gov/v2/projects/search';

const json = (body, status = 200, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** fetch stub that returns the given responses (or throws errors) in order; the last one repeats. */
function sequence(...items) {
  const fn = vi.fn(async () => {
    const next = items.length > 1 ? items.shift() : items[0];
    if (next instanceof Error) throw next;
    // Clone so a repeated (last) Response can be read on every attempt.
    return next instanceof Response ? next.clone() : next;
  });
  return fn;
}

/** fetch stub that never responds until its signal aborts. */
function hangingFetch() {
  return vi.fn(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        if (init.signal.aborted) return reject(init.signal.reason);
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
  );
}

function client(overrides = {}) {
  const sleep = overrides.sleep ?? vi.fn(async () => {});
  const http = new HttpClient({ service: 'Test API', retryBaseMs: 1000, maxRetries: 3, sleep, ...overrides });
  return { http, sleep };
}

async function catchError(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected promise to reject');
}

describe('HttpClient request construction', () => {
  it('sends JSON POST with body and headers', async () => {
    const fetch = sequence(json({ ok: true }));
    const { http } = client({ fetch, headers: { 'User-Agent': 'test-agent' } });
    const result = await http.request(URL_, { json: { criteria: { fiscal_years: [2024] }, limit: 10 } });

    expect(result).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'test-agent' });
    expect(JSON.parse(init.body)).toEqual({ criteria: { fiscal_years: [2024] }, limit: 10 });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends form POST from URLSearchParams', async () => {
    const fetch = sequence(json({ result: {} }));
    const { http } = client({ fetch });
    const form = new URLSearchParams({ db: 'pubmed', id: '1,2,3', retmode: 'json' });
    await http.request('https://eutils.example/esummary.fcgi', { form });

    const [, init] = fetch.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(init.body).toBe('db=pubmed&id=1%2C2%2C3&retmode=json');
  });

  it('sends GET without body or content type by default', async () => {
    const fetch = sequence(json([{ pmid: 1 }]));
    const { http } = client({ fetch });
    expect(await http.request('https://icite.example/api/pubs?pmids=1')).toEqual([{ pmid: 1 }]);

    const [, init] = fetch.mock.calls[0];
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({ Accept: 'application/json' });
  });

  it('does not share header objects between requests', async () => {
    const fetch = sequence(json({}));
    const { http } = client({ fetch });
    await http.request(URL_, { json: {} });
    await http.request(URL_);
    expect(fetch.mock.calls[1][1].headers).toEqual({ Accept: 'application/json' });
  });
});

describe('HttpClient response parsing', () => {
  it('returns undefined for an empty successful body', async () => {
    const { http } = client({ fetch: sequence(new Response('', { status: 200 })) });
    expect(await http.request(URL_)).toBeUndefined();
  });

  it('returns raw text for a non-JSON successful body', async () => {
    const { http } = client({ fetch: sequence(new Response('<html>hi</html>', { status: 200 })) });
    expect(await http.request(URL_)).toBe('<html>hi</html>');
  });

  it('truncates very long non-JSON bodies to 2000 chars', async () => {
    const { http } = client({ fetch: sequence(new Response('x'.repeat(5000), { status: 200 })) });
    const body = await http.request(URL_);
    expect(body).toHaveLength(2001);
    expect(body.endsWith('…')).toBe(true);
  });
});

describe('HttpClient retries', () => {
  it('retries 429 honoring Retry-After seconds when longer than the backoff', async () => {
    const fetch = sequence(json({ message: 'slow down' }, 429, { 'Retry-After': '5' }), json({ ok: 1 }));
    const { http, sleep } = client({ fetch });
    expect(await http.request(URL_, { json: {} })).toEqual({ ok: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[5000]]);
  });

  it('uses the backoff when Retry-After is shorter', async () => {
    const fetch = sequence(json({}, 429, { 'Retry-After': '0' }), json({ ok: 1 }));
    const { http, sleep } = client({ fetch });
    await http.request(URL_);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[1000]]);
  });

  it('caps Retry-After seconds at 30 s', async () => {
    const fetch = sequence(json({}, 429, { 'Retry-After': '120' }), json({ ok: 1 }));
    const { http, sleep } = client({ fetch });
    await http.request(URL_);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[30_000]]);
  });

  it('honors Retry-After as an HTTP-date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.UTC(2026, 11, 4, 12, 0, 0); // exact second boundary
    vi.setSystemTime(now);
    const fetch = sequence(json({}, 429, { 'Retry-After': new Date(now + 7_000).toUTCString() }), json({ ok: 1 }));
    const { http, sleep } = client({ fetch });
    await http.request(URL_);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[7_000]]);
  });

  it('caps an HTTP-date Retry-After at 30 s and treats past dates as 0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    vi.setSystemTime(now);
    const fetch = sequence(
      json({}, 429, { 'Retry-After': new Date(now + 3_600_000).toUTCString() }),
      json({}, 429, { 'Retry-After': new Date(now - 60_000).toUTCString() }),
      json({ ok: 1 }),
    );
    const { http, sleep } = client({ fetch });
    await http.request(URL_);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[30_000], [2_000]]);
  });

  it('ignores an unparseable Retry-After header', async () => {
    const fetch = sequence(json({}, 429, { 'Retry-After': 'soon-ish' }), json({ ok: 1 }));
    const { http, sleep } = client({ fetch });
    await http.request(URL_);
    expect(sleep.mock.calls.map(([ms]) => [ms])).toEqual([[1000]]);
  });

  it('throws RATE_LIMIT with retryAfterMs once retries are exhausted', async () => {
    const fetch = sequence(json(['Too many'], 429, { 'Retry-After': '2' }));
    const { http, sleep } = client({ fetch, maxRetries: 2 });
    const error = await catchError(http.request(URL_));
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error.code).toBe(ErrorCodes.RATE_LIMIT);
    expect(error.status).toBe(429);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterMs).toBe(2000);
    expect(error.details.detail).toBe('Too many');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it.each([502, 503, 504])('retries HTTP %i and then succeeds', async (status) => {
    const fetch = sequence(json({ message: 'gateway' }, status), json({ ok: status }));
    const { http, sleep } = client({ fetch });
    expect(await http.request(URL_)).toEqual({ ok: status });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it.each([502, 503, 504])('HTTP %i becomes a retryable API_ERROR after maxRetries', async (status) => {
    const fetch = sequence(json({ message: 'Service Unavailable' }, status));
    const { http } = client({ fetch, maxRetries: 1 });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.API_ERROR);
    expect(error.status).toBe(status);
    expect(error.retryable).toBe(true);
    expect(error.message).toContain(`HTTP ${status}`);
    expect(error.message).toContain('Service Unavailable');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('backoff doubles each attempt: base, 2x, 4x', async () => {
    const fetch = sequence(json({}, 503));
    const { http, sleep } = client({ fetch, maxRetries: 3, retryBaseMs: 250 });
    await catchError(http.request(URL_));
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([250, 500, 1000]);
  });

  it('caps the exponential backoff at 30 s', async () => {
    const fetch = sequence(json({}, 503));
    const { http, sleep } = client({ fetch, maxRetries: 7, retryBaseMs: 1000 });
    await catchError(http.request(URL_));
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('maxRetries: 0 means a single attempt', async () => {
    const fetch = sequence(json({}, 503));
    const { http, sleep } = client({ fetch, maxRetries: 0 });
    await catchError(http.request(URL_));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('negative maxRetries is clamped to 0', async () => {
    const fetch = sequence(json({}, 503));
    const { http } = client({ fetch, maxRetries: -5 });
    await catchError(http.request(URL_));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('times out an attempt as a retryable TIMEOUT', async () => {
    const fetch = hangingFetch();
    const { http, sleep } = client({ fetch, timeoutMs: 20, maxRetries: 0 });
    const error = await catchError(http.request(URL_));
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error.code).toBe(ErrorCodes.TIMEOUT);
    expect(error.retryable).toBe(true);
    expect(error.message).toContain('20 ms');
    expect(error.details).toMatchObject({ service: 'Test API', method: 'GET', url: URL_ });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries a timeout and succeeds on the next attempt', async () => {
    const hang = hangingFetch();
    const fetch = vi.fn().mockImplementationOnce(hang).mockResolvedValueOnce(json({ ok: 1 }));
    const { http, sleep } = client({ fetch, timeoutMs: 20, maxRetries: 2 });
    expect(await http.request(URL_)).toEqual({ ok: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('classifies a fetch TimeoutError as TIMEOUT even without our signal firing', async () => {
    const err = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const { http } = client({ fetch: sequence(err), maxRetries: 0 });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.TIMEOUT);
  });

  it('turns network failures into retryable NETWORK_ERROR with the cause code', async () => {
    const netErr = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    const fetch = sequence(netErr);
    const { http, sleep } = client({ fetch, maxRetries: 2 });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.NETWORK_ERROR);
    expect(error.retryable).toBe(true);
    expect(error.message).toContain('ECONNRESET');
    expect(error.message).toContain('Test API');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('falls back to the error message when there is no cause code', async () => {
    const { http } = client({ fetch: sequence(new TypeError('getaddrinfo ENOTFOUND')), maxRetries: 0 });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.NETWORK_ERROR);
    expect(error.message).toContain('getaddrinfo ENOTFOUND');
  });

  it('recovers from a network error on retry', async () => {
    const fetch = sequence(new TypeError('fetch failed'), json({ ok: 1 }));
    const { http } = client({ fetch });
    expect(await http.request(URL_)).toEqual({ ok: 1 });
  });
});

describe('HttpClient non-retryable errors', () => {
  it('does NOT retry HTTP 500 (RePORTER uses it for deterministic request errors)', async () => {
    const fetch = sequence(json({ message: 'An unexpected error occurred. Please try again later.' }, 500));
    const { http, sleep } = client({ fetch });
    const error = await catchError(http.request(URL_, { json: { sort_field: 'project_title' } }));
    expect(error.code).toBe(ErrorCodes.API_ERROR);
    expect(error.status).toBe(500);
    expect(error.retryable).toBe(false);
    expect(error.message).toBe('Test API server error (HTTP 500): An unexpected error occurred. Please try again later.');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('404 -> NOT_FOUND, not retried', async () => {
    const fetch = sequence(json({ message: 'nope' }, 404));
    const { http } = client({ fetch });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.NOT_FOUND);
    expect(error.status).toBe(404);
    expect(error.retryable).toBe(false);
    expect(error.details.detail).toBe('nope');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('400 with an HTML-escaped array body -> INVALID_PARAMS with unescaped message, not retried', async () => {
    const body = ['Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT.', 'Value &quot;x&quot; isn&#39;t &lt;valid&gt; &amp; such'];
    const fetch = sequence(json(body, 400));
    const { http, sleep } = client({ fetch });
    const error = await catchError(http.request(URL_, { json: {} }));
    expect(error.code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(error.status).toBe(400);
    expect(error.retryable).toBe(false);
    expect(error.message).toBe(
      'Test API rejected the request (HTTP 400): Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT.; Value "x" isn\'t <valid> & such',
    );
    expect(error.details).toMatchObject({ service: 'Test API', method: 'POST', url: URL_ });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('4xx with a {message} body uses the message', async () => {
    const fetch = sequence(json({ message: 'Invalid &quot;limit&quot;' }, 422));
    const { http } = client({ fetch });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(error.message).toBe('Test API rejected the request (HTTP 422): Invalid "limit"');
  });

  it('4xx with an empty body has no trailing detail', async () => {
    const fetch = sequence(new Response('', { status: 403 }));
    const { http } = client({ fetch });
    const error = await catchError(http.request(URL_));
    expect(error.code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(error.message).toBe('Test API rejected the request (HTTP 403)');
  });

  it('4xx with a plain-text body uses the text', async () => {
    const fetch = sequence(new Response('Bad Request', { status: 400 }));
    const { http } = client({ fetch });
    const error = await catchError(http.request(URL_));
    expect(error.message).toBe('Test API rejected the request (HTTP 400): Bad Request');
  });
});

describe('HttpClient caller cancellation', () => {
  it('a pre-aborted caller signal fails fast as a non-retryable cancellation', async () => {
    const fetch = hangingFetch();
    const { http, sleep } = client({ fetch });
    const controller = new AbortController();
    controller.abort();
    const error = await catchError(http.request(URL_, { signal: controller.signal }));
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error.code).toBe(ErrorCodes.API_ERROR);
    expect(error.message).toContain('cancelled');
    expect(error.retryable).toBe(false);
    // Fails before touching the rate limiter or the network.
    expect(fetch).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('aborting mid-request cancels it and does not retry', async () => {
    const fetch = hangingFetch();
    const { http, sleep } = client({ fetch, timeoutMs: 60_000 });
    const controller = new AbortController();
    const promise = http.request(URL_, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    const error = await catchError(promise);
    expect(error.code).toBe(ErrorCodes.API_ERROR);
    expect(error.message).toContain('cancelled');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('does not retry a retryable failure once the caller has aborted', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      controller.abort();
      return json({}, 503);
    });
    const { http, sleep } = client({ fetch });
    const error = await catchError(http.request(URL_, { signal: controller.signal }));
    expect(error.status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('passes a combined signal to fetch that reflects the caller abort', async () => {
    const controller = new AbortController();
    let seen;
    const fetch = vi.fn(async (_url, init) => {
      seen = init.signal;
      return json({});
    });
    const { http } = client({ fetch });
    await http.request(URL_, { signal: controller.signal });
    expect(seen).not.toBe(controller.signal);
    expect(seen.aborted).toBe(false);
    controller.abort();
    expect(seen.aborted).toBe(true);
  });
});

describe('HttpClient body-read failures', () => {
  /** Response whose body stream errors when the request signal aborts. */
  function stallingBodyFetch() {
    return vi.fn(async (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"results": ['));
          init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    });
  }

  // The per-attempt timeout also covers reading the body.
  it('a timeout while reading the response body is a retryable TIMEOUT', async () => {
    const { http } = client({ fetch: stallingBodyFetch(), timeoutMs: 20, maxRetries: 0 });
    const error = await catchError(http.request(URL_));
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error.code).toBe(ErrorCodes.TIMEOUT);
    expect(error.retryable).toBe(true);
  });

  // A connection reset mid-body (undici rejects text() with "terminated").
  it('a network error while reading the body is a retryable NETWORK_ERROR and is retried', async () => {
    const broken = {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } });
      },
    };
    const fetch = vi.fn().mockResolvedValueOnce(broken).mockResolvedValueOnce(json({ ok: 1 }));
    const { http } = client({ fetch, maxRetries: 1 });
    expect(await http.request(URL_)).toEqual({ ok: 1 });
  });

  it('a caller abort while reading the body is a non-retryable cancellation', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async (_url, init) => {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"partial":'));
          init.signal.addEventListener('abort', () => c.error(init.signal.reason), { once: true });
        },
      });
      setTimeout(() => controller.abort(), 5);
      return new Response(stream, { status: 200 });
    });
    const { http } = client({ fetch, maxRetries: 2 });
    const error = await catchError(http.request(URL_, { signal: controller.signal }));
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error.message).toMatch(/cancelled/);
    expect(error.retryable).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('HttpClient rate limiter integration', () => {
  it('acquires a token before every attempt, including retries', async () => {
    const events = [];
    const rateLimiter = { acquire: vi.fn(async () => events.push('acquire')) };
    const fetch = vi.fn(async () => {
      events.push('fetch');
      return events.filter((e) => e === 'fetch').length < 3 ? json({}, 503) : json({ ok: 1 });
    });
    const { http } = client({ fetch, rateLimiter });
    expect(await http.request(URL_)).toEqual({ ok: 1 });
    expect(rateLimiter.acquire).toHaveBeenCalledTimes(3);
    expect(events).toEqual(['acquire', 'fetch', 'acquire', 'fetch', 'acquire', 'fetch']);
  });

  it('waits for the rate limiter before calling fetch', async () => {
    let release;
    const rateLimiter = { acquire: () => new Promise((r) => (release = r)) };
    const fetch = sequence(json({ ok: 1 }));
    const { http } = client({ fetch, rateLimiter });
    const promise = http.request(URL_);
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    release();
    expect(await promise).toEqual({ ok: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('redact', () => {
  it('removes api_key and email query values, case-insensitively', () => {
    expect(redact('https://e.example/esummary.fcgi?db=pubmed&api_key=SECRET123&email=me@x.org&tool=t')).toBe(
      'https://e.example/esummary.fcgi?db=pubmed&api_key=[redacted]&email=[redacted]&tool=t',
    );
    expect(redact('https://e.example/x?API_KEY=abc')).toBe('https://e.example/x?API_KEY=[redacted]');
    expect(redact('https://e.example/x?Email=abc&b=1')).toBe('https://e.example/x?Email=[redacted]&b=1');
  });

  it('leaves other URLs untouched and does not match look-alike params', () => {
    expect(redact(URL_)).toBe(URL_);
    expect(redact('https://e.example/x?my_api_key=1&emails=2')).toBe('https://e.example/x?my_api_key=1&emails=2');
  });

  it('is applied to URLs in error details (no secret leaks in toJSON)', async () => {
    const url = 'https://e.example/esummary.fcgi?db=pubmed&api_key=SECRET123&email=me@x.org';
    for (const fetch of [sequence(json({ message: 'bad' }, 400)), sequence(new TypeError('fetch failed')), hangingFetch()]) {
      const { http } = client({ fetch, maxRetries: 0, timeoutMs: 20 });
      const error = await catchError(http.request(url));
      expect(error).toBeInstanceOf(NIHReporterError);
      expect(error.details.url).toBe('https://e.example/esummary.fcgi?db=pubmed&api_key=[redacted]&email=[redacted]');
      const serialized = JSON.stringify(error.toJSON()) + error.message;
      expect(serialized).not.toContain('SECRET123');
      expect(serialized).not.toContain('me@x.org');
    }
  });
});

describe('unescapeHtml / summarizeErrorBody', () => {
  it('unescapes the entities RePORTER emits', () => {
    expect(unescapeHtml('&quot;a&quot; &#39;b&#39; &apos;c&apos; &lt;d&gt; &amp;')).toBe('"a" \'b\' \'c\' <d> &');
  });

  it('does not double-unescape', () => {
    expect(unescapeHtml('&amp;lt;')).toBe('&lt;');
  });

  it('summarizes the known RePORTER error body shapes', () => {
    expect(summarizeErrorBody(undefined)).toBeUndefined();
    expect(summarizeErrorBody(null)).toBeUndefined();
    expect(summarizeErrorBody('')).toBeUndefined();
    expect(summarizeErrorBody(['a', 'b'])).toBe('a; b');
    expect(summarizeErrorBody([{ message: 'm' }, 3])).toBe('m; 3');
    expect(summarizeErrorBody({ message: 'x &amp; y' })).toBe('x & y');
    expect(summarizeErrorBody({ title: 'T' })).toBe('T');
    expect(summarizeErrorBody({ error: 'E' })).toBe('E');
    expect(summarizeErrorBody({ other: 1 })).toBe('{"other":1}');
  });

  it('truncates long summaries to 1000 chars', () => {
    const out = summarizeErrorBody('y'.repeat(3000));
    expect(out).toHaveLength(1001);
    expect(out.endsWith('…')).toBe(true);
  });
});
