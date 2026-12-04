import { describe, it, expect } from 'vitest';
import { NIHReporterError, ErrorCodes, toolErrorResult } from '../../src/utils/errors.js';
import { loadConfig, SERVER_NAME, SERVER_VERSION } from '../../src/config.js';

describe('ErrorCodes', () => {
  it('exposes the standard codes and is frozen', () => {
    expect(ErrorCodes).toMatchObject({
      INVALID_PARAMS: 'INVALID_PARAMS',
      API_ERROR: 'API_ERROR',
      RATE_LIMIT: 'RATE_LIMIT',
      TIMEOUT: 'TIMEOUT',
      NOT_FOUND: 'NOT_FOUND',
      NETWORK_ERROR: 'NETWORK_ERROR',
    });
    expect(Object.isFrozen(ErrorCodes)).toBe(true);
  });
});

describe('NIHReporterError', () => {
  it('is an Error with code, details, retryable, status and retryAfterMs', () => {
    const err = new NIHReporterError(ErrorCodes.RATE_LIMIT, 'slow', { url: 'u' }, { retryable: true, status: 429, retryAfterMs: 5000 });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('NIHReporterError');
    expect(err.message).toBe('slow');
    expect(err.code).toBe('RATE_LIMIT');
    expect(err.details).toEqual({ url: 'u' });
    expect(err.retryable).toBe(true);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(5000);
  });

  it('defaults: empty details, not retryable, no status', () => {
    const err = new NIHReporterError(ErrorCodes.INVALID_PARAMS, 'bad');
    expect(err.details).toEqual({});
    expect(err.retryable).toBe(false);
    expect(err.status).toBeUndefined();
  });

  it('toJSON includes status and details when present, never retryAfterMs', () => {
    const err = new NIHReporterError(ErrorCodes.RATE_LIMIT, 'slow', { url: 'u' }, { retryable: true, status: 429, retryAfterMs: 5000 });
    expect(err.toJSON()).toEqual({ code: 'RATE_LIMIT', message: 'slow', status: 429, retryable: true, details: { url: 'u' } });
  });

  it('toJSON omits undefined status and empty/null details but always has retryable', () => {
    expect(new NIHReporterError(ErrorCodes.NOT_FOUND, 'gone').toJSON()).toEqual({ code: 'NOT_FOUND', message: 'gone', retryable: false });
    expect(new NIHReporterError(ErrorCodes.NOT_FOUND, 'gone', null).toJSON()).toEqual({ code: 'NOT_FOUND', message: 'gone', retryable: false });
  });

  it('toJSON keeps status 0', () => {
    expect(new NIHReporterError(ErrorCodes.API_ERROR, 'x', {}, { status: 0 }).toJSON()).toHaveProperty('status', 0);
  });

  it('JSON.stringify uses toJSON', () => {
    const err = new NIHReporterError(ErrorCodes.TIMEOUT, 't', {}, { retryable: true });
    expect(JSON.parse(JSON.stringify(err))).toEqual({ code: 'TIMEOUT', message: 't', retryable: true });
  });
});

describe('toolErrorResult', () => {
  it('wraps an NIHReporterError as an MCP error result', () => {
    const err = new NIHReporterError(ErrorCodes.INVALID_PARAMS, 'limit too big', { field: 'limit' }, { status: 400 });
    const result = toolErrorResult(err);
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: { code: 'INVALID_PARAMS', message: 'limit too big', status: 400, retryable: false, details: { field: 'limit' } },
    });
  });

  it('maps a plain Error to INTERNAL_ERROR with its message', () => {
    const result = toolErrorResult(new TypeError('cannot read x'));
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'cannot read x' } });
  });

  it('maps non-Error throwables via String()', () => {
    expect(JSON.parse(toolErrorResult('just a string').content[0].text)).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'just a string' } });
    expect(JSON.parse(toolErrorResult(undefined).content[0].text).error.message).toBe('undefined');
  });

  it('pretty-prints the JSON payload', () => {
    expect(toolErrorResult(new Error('x')).content[0].text).toContain('\n  ');
  });
});

describe('loadConfig defaults', () => {
  const config = loadConfig({});

  it('names the server', () => {
    expect(config.server).toEqual({ name: SERVER_NAME, version: SERVER_VERSION });
    expect(SERVER_NAME).toBe('nih-reporter-mcp');
  });

  it('defaults the RePORTER client to 1 req/s, burst 1, 60 s timeout, 3 retries', () => {
    expect(config.reporter).toEqual({
      baseURL: 'https://api.reporter.nih.gov',
      timeoutMs: 60_000,
      maxRetries: 3,
      requestsPerSecond: 1,
      burstCapacity: 1,
    });
  });

  it('defaults NCBI enrichment on, without credentials', () => {
    expect(config.ncbi).toEqual({
      enabled: true,
      baseURL: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
      apiKey: undefined,
      email: undefined,
      tool: 'nih-reporter-mcp',
      timeoutMs: 30_000,
    });
  });

  it('defaults the cache and HTTP transport', () => {
    expect(config.cache).toEqual({ enabled: true, ttlMs: 3_600_000, maxEntries: 500, maxBytes: 50_000_000, pmidMaxEntries: 10_000 });
    expect(config.http).toEqual({ port: 3000, host: '127.0.0.1', allowedOrigins: [], allowedHosts: [], sessionTtlMs: 1_800_000, maxSessions: 100 });
  });

  it('loadConfig() with no argument reads process.env', () => {
    const saved = process.env.MCP_HTTP_PORT;
    process.env.MCP_HTTP_PORT = '4567';
    try {
      expect(loadConfig().http.port).toBe(4567);
    } finally {
      if (saved === undefined) delete process.env.MCP_HTTP_PORT;
      else process.env.MCP_HTTP_PORT = saved;
    }
  });
});

describe('loadConfig environment overrides', () => {
  it('parses numeric overrides', () => {
    const config = loadConfig({
      NIH_API_TIMEOUT: '30000',
      NIH_API_MAX_RETRIES: '5',
      RATE_LIMIT_REQUESTS_PER_SECOND: '0.5',
      RATE_LIMIT_BURST_CAPACITY: ' 5 ',
      NCBI_TIMEOUT: '1000',
      CACHE_TTL: '0',
      CACHE_MAX_SIZE: '1000',
      MCP_HTTP_PORT: '8080',
    });
    expect(config.reporter).toMatchObject({ timeoutMs: 30_000, maxRetries: 5, requestsPerSecond: 0.5, burstCapacity: 5 });
    expect(config.ncbi.timeoutMs).toBe(1000);
    expect(config.cache).toMatchObject({ ttlMs: 0, maxEntries: 1000 });
    expect(config.http.port).toBe(8080);
  });

  it.each(['abc', 'Infinity', '-Infinity', 'NaN', '', '12abc'])('falls back to the default for invalid number %j', (value) => {
    const config = loadConfig({ NIH_API_TIMEOUT: value, CACHE_MAX_SIZE: value, MCP_HTTP_PORT: value });
    expect(config.reporter.timeoutMs).toBe(60_000);
    expect(config.cache.maxEntries).toBe(500);
    expect(config.http.port).toBe(3000);
  });

  it.each(['false', 'FALSE', ' False ', '0', 'no', 'NO', 'off', 'Off'])('treats %j as false', (value) => {
    const config = loadConfig({ CACHE_ENABLED: value, NCBI_ENRICHMENT_ENABLED: value });
    expect(config.cache.enabled).toBe(false);
    expect(config.ncbi.enabled).toBe(false);
  });

  it.each(['true', '1', 'yes', 'on', 'nope'])('treats %j as true', (value) => {
    expect(loadConfig({ CACHE_ENABLED: value }).cache.enabled).toBe(true);
  });

  it('treats an empty boolean as the default', () => {
    expect(loadConfig({ CACHE_ENABLED: '', NCBI_ENRICHMENT_ENABLED: '' })).toMatchObject({ cache: { enabled: true }, ncbi: { enabled: true } });
  });

  it('strips trailing slashes from base URLs', () => {
    const config = loadConfig({ NIH_API_BASE_URL: 'http://localhost:9999/', NCBI_EUTILS_BASE_URL: 'https://mirror.example/eutils///' });
    expect(config.reporter.baseURL).toBe('http://localhost:9999');
    expect(config.ncbi.baseURL).toBe('https://mirror.example/eutils');
  });

  it('keeps path segments of base URLs', () => {
    expect(loadConfig({ NIH_API_BASE_URL: 'https://proxy.example/reporter' }).reporter.baseURL).toBe('https://proxy.example/reporter');
  });

  it('empty base URLs fall back to the defaults', () => {
    const config = loadConfig({ NIH_API_BASE_URL: '', NCBI_EUTILS_BASE_URL: '' });
    expect(config.reporter.baseURL).toBe('https://api.reporter.nih.gov');
    expect(config.ncbi.baseURL).toBe('https://eutils.ncbi.nlm.nih.gov/entrez/eutils');
  });

  it('passes NCBI credentials through only when set', () => {
    expect(loadConfig({ NCBI_API_KEY: 'k', NCBI_EMAIL: 'a@b.c' }).ncbi).toMatchObject({ apiKey: 'k', email: 'a@b.c' });
    expect(loadConfig({ NCBI_API_KEY: '', NCBI_EMAIL: '' }).ncbi).toMatchObject({ apiKey: undefined, email: undefined });
  });

  it('overrides the HTTP host', () => {
    expect(loadConfig({ MCP_HTTP_HOST: '0.0.0.0' }).http.host).toBe('0.0.0.0');
  });
});

describe('loadConfig HTTP lists', () => {
  it('parses comma-separated origin and host allow-lists', () => {
    const c = loadConfig({ MCP_HTTP_ALLOWED_ORIGINS: 'https://a.example, ,https://b.example', MCP_HTTP_ALLOWED_HOSTS: 'myhost.local' });
    expect(c.http.allowedOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(c.http.allowedHosts).toEqual(['myhost.local']);
  });
});
