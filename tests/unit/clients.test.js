/**
 * Unit tests for the HTTP API clients (RePORTER, PubMed ESummary, iCite) with
 * an injected fetch. No real network, no real rate-limit waits.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { LIMITS, ReporterClient } from '../../src/api/reporter-client.js';
import { PubMedClient, normalizeSummary } from '../../src/api/pubmed-client.js';
import { ICiteClient } from '../../src/api/icite-client.js';
import { ResponseCache } from '../../src/utils/cache.js';
import { NIHReporterError } from '../../src/utils/errors.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const projectsFixture = fixture('projects-core-R33MH125126.json');
const publicationsFixture = fixture('publications-R01GM123456.json');
const esummaryFixture = fixture('esummary.json');
const FIXTURE_PMIDS = ['22642909', '30024376', '32995509', '39793560', '31527666'];

const noLimit = () => ({ acquire: vi.fn(async () => {}) });
const noSleep = vi.fn(async () => {});

/** A fetch mock that answers every call with a fresh Response built from handler(url, init). */
function mockFetch(handler) {
  return vi.fn(async (url, init) => {
    const out = await handler(String(url), init);
    if (out instanceof Response) return out;
    const body = typeof out === 'string' ? out : out === undefined ? '' : JSON.stringify(out);
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

const reporter = (fetch, opts = {}) => new ReporterClient({ fetch, sleep: noSleep, rateLimiter: noLimit(), maxRetries: 0, ...opts });
const pubmed = (fetch, opts = {}) => new PubMedClient({ fetch, sleep: noSleep, rateLimiter: noLimit(), ...opts });
const icite = (fetch, opts = {}) => new ICiteClient({ fetch, sleep: noSleep, rateLimiter: noLimit(), ...opts });

/** ESummary-like response for a list of ids. */
function esummaryFor(ids, overrides = {}) {
  const result = { uids: ids };
  for (const id of ids) {
    result[id] = overrides[id] ?? { uid: id, title: `Title ${id}`, source: 'J', sortpubdate: '2020/01/01 00:00', articleids: [], attributes: [] };
  }
  return { header: { type: 'esummary', version: '0.3' }, result };
}

const formOf = (init) => new URLSearchParams(init.body);

// ---------------------------------------------------------------------------
describe('ReporterClient', () => {
  it('POSTs JSON to /v2/projects/search and returns the parsed body', async () => {
    const fetch = mockFetch(() => projectsFixture);
    const body = { criteria: { project_nums: ['R33MH125126'] }, offset: 0, limit: 3, sort_field: 'fiscal_year', sort_order: 'desc' };
    const data = await reporter(fetch).searchProjects(body);

    expect(data).toEqual(projectsFixture);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.reporter.nih.gov/v2/projects/search');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers.Accept).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual(body);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('POSTs JSON to /v2/publications/search', async () => {
    const fetch = mockFetch(() => publicationsFixture);
    const body = { criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 5, sort_field: 'pmid', sort_order: 'desc' };
    const data = await reporter(fetch).searchPublications(body);
    expect(data.results).toHaveLength(5);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.reporter.nih.gov/v2/publications/search');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it('strips trailing slashes from a custom baseURL', async () => {
    const fetch = mockFetch(() => ({ meta: {}, results: [] }));
    await reporter(fetch, { baseURL: 'https://example.test/api///' }).searchProjects({ criteria: { appl_ids: [1] }, limit: 1 });
    expect(fetch.mock.calls[0][0]).toBe('https://example.test/api/v2/projects/search');
  });

  it('acquires a rate-limit token per request', async () => {
    const rateLimiter = noLimit();
    const fetch = mockFetch(() => ({ meta: {}, results: [] }));
    const client = reporter(fetch, { rateLimiter });
    await client.searchProjects({ criteria: { appl_ids: [1] }, limit: 1 });
    await client.searchPublications({ criteria: { pmids: [1] }, limit: 1 });
    expect(rateLimiter.acquire).toHaveBeenCalledTimes(2);
  });

  describe('result-window checks (no request is sent)', () => {
    const projects = [
      ['limit 0', { offset: 0, limit: 0 }],
      ['limit 501', { offset: 0, limit: 501 }],
      ['non-integer limit', { offset: 0, limit: 2.5 }],
      ['string limit', { offset: 0, limit: '10' }],
      ['negative offset', { offset: -1, limit: 10 }],
      ['non-integer offset', { offset: 1.5, limit: 10 }],
      ['offset + limit = 15,001', { offset: 14_501, limit: 500 }],
      ['offset 14,999 + limit 2', { offset: 14_999, limit: 2 }],
      ['offset 15,000', { offset: 15_000, limit: 1 }],
      ['offset 14,951 with default limit 50', { offset: 14_951 }],
    ];

    it.each(projects)('projects: rejects %s', async (_label, page) => {
      const fetch = mockFetch(() => ({ results: [] }));
      const client = reporter(fetch);
      const err = await (async () => client.searchProjects({ criteria: { fiscal_years: [2024] }, ...page }))().catch((e) => e);
      expect(err).toBeInstanceOf(NIHReporterError);
      expect(err.code).toBe('INVALID_PARAMS');
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
      ['offset + limit = 15,000', { offset: 14_500, limit: 500 }],
      ['limit 500', { offset: 0, limit: 500 }],
      ['limit 1', { limit: 1 }],
      ['no paging fields', {}],
    ])('projects: accepts %s', async (_label, page) => {
      const fetch = mockFetch(() => ({ results: [] }));
      await expect(reporter(fetch).searchProjects({ criteria: { fiscal_years: [2024] }, ...page })).resolves.toEqual({ results: [] });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['offset 14,999 + limit 1', { offset: 14_999, limit: 1 }, 1],
      ['offset 14,950 with default limit 50', { offset: 14_950 }, 50],
      ['offset 9,000 + limit 20', { offset: 9_000, limit: 20 }, 20],
    ])('projects: accepts deep %s, widening the request to 500 and slicing', async (_label, page, limit) => {
      const rows = Array.from({ length: 500 }, (_, i) => ({ appl_id: i + 1 }));
      const fetch = mockFetch(() => ({ meta: { total: 20_000, limit: 500 }, results: rows }));
      const out = await reporter(fetch).searchProjects({ criteria: { fiscal_years: [2024] }, ...page });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ offset: page.offset, limit: 500 });
      expect(out.results).toHaveLength(limit);
      expect(out.results[0]).toEqual({ appl_id: 1 });
      expect(out.meta).toEqual({ total: 20_000, limit });
    });

    it('projects: does not widen shallow pages (offset 8,999)', async () => {
      const fetch = mockFetch(() => ({ results: [] }));
      await reporter(fetch).searchProjects({ criteria: { fiscal_years: [2024] }, offset: 8_999, limit: 1 });
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ offset: 8_999, limit: 1 });
    });

    it('projects: error message explains the 15,000 window', async () => {
      const client = reporter(mockFetch(() => ({ results: [] })));
      await expect(async () => client.searchProjects({ criteria: {}, offset: 14_600, limit: 500 })).rejects.toMatchObject({
        code: 'INVALID_PARAMS',
        message: expect.stringMatching(/first 15,000 project records.*offset \+ limit = 15100/),
        details: { offset: 14_600, limit: 500, maxResultWindow: LIMITS.PROJECT_MAX_RESULT_WINDOW },
      });
    });

    it.each([
      ['offset + limit = 10,001', { offset: 9_501, limit: 500 }],
      ['offset 9,999 + limit 2', { offset: 9_999, limit: 2 }],
      ['offset 10,000', { offset: 10_000, limit: 1 }],
      ['limit 0', { offset: 0, limit: 0 }],
      ['limit 501', { offset: 0, limit: 501 }],
      ['negative offset', { offset: -5, limit: 1 }],
      // A window that is fine for projects is still too large for publications
      ['offset 12,000 (valid for projects)', { offset: 12_000, limit: 10 }],
    ])('publications: rejects %s', async (_label, page) => {
      const fetch = mockFetch(() => ({ results: [] }));
      const client = reporter(fetch);
      await expect(async () => client.searchPublications({ criteria: { pmids: [1] }, ...page })).rejects.toMatchObject({
        code: 'INVALID_PARAMS',
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
      ['offset + limit = 10,000', { offset: 9_500, limit: 500 }],
      ['offset 9,999 + limit 1', { offset: 9_999, limit: 1 }],
    ])('publications: accepts %s', async (_label, page) => {
      const fetch = mockFetch(() => ({ results: [] }));
      await reporter(fetch).searchPublications({ criteria: { pmids: [1] }, ...page });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    // BUG (src/api/reporter-client.js:62-65, 72-75): searchProjects/searchPublications
    // are documented as promise-returning but call checkWindow() synchronously, so an
    // invalid window throws instead of returning a rejected promise. A caller using
    // `client.searchProjects(body).catch(handler)` (or Promise.allSettled over
    // already-started calls) crashes instead of handling the error.
    it('returns a rejected promise (not a synchronous throw) for an invalid window', async () => {
      const client = reporter(mockFetch(() => ({ results: [] })));
      let result;
      expect(() => {
        result = client.searchProjects({ criteria: {}, offset: 0, limit: 0 });
      }).not.toThrow();
      await expect(result).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    });

    it('exposes the verified limits', () => {
      expect(LIMITS).toEqual({ MAX_LIMIT: 500, PROJECT_MAX_RESULT_WINDOW: 15_000, PUBLICATION_MAX_RESULT_WINDOW: 10_000, DEEP_OFFSET: 9_000 });
    });
  });

  describe('response-shape check', () => {
    it.each([
      ['an empty object', {}],
      ['results: null', { meta: { total: 0 }, results: null }],
      ['results as an object', { results: { a: 1 } }],
      ['a JSON array', [1, 2]],
      ['a JSON number', 5],
    ])('rejects %s with API_ERROR', async (_label, payload) => {
      const client = reporter(mockFetch(() => payload));
      await expect(client.searchProjects({ criteria: { appl_ids: [1] }, limit: 1 })).rejects.toMatchObject({
        name: 'NIHReporterError',
        code: 'API_ERROR',
        message: 'NIH RePORTER API returned an unexpected response shape',
      });
    });

    it('rejects a non-JSON body and reports a snippet of it', async () => {
      const client = reporter(mockFetch(() => '<html>maintenance</html>'));
      await expect(client.searchPublications({ criteria: { pmids: [1] }, limit: 1 })).rejects.toMatchObject({
        code: 'API_ERROR',
        details: { path: '/v2/publications/search', received: '<html>maintenance</html>' },
      });
    });

    it('rejects an empty body', async () => {
      const client = reporter(mockFetch(() => new Response('', { status: 200 })));
      await expect(client.searchProjects({ criteria: { appl_ids: [1] }, limit: 1 })).rejects.toMatchObject({
        code: 'API_ERROR',
        details: { received: 'undefined' },
      });
    });
  });

  describe('caching', () => {
    const body = { criteria: { fiscal_years: [2024], org_states: ['NM'] }, offset: 0, limit: 10, sort_field: 'fiscal_year', sort_order: 'desc' };

    it('does not cache by default', async () => {
      const fetch = mockFetch(() => ({ results: [] }));
      const client = reporter(fetch);
      await client.searchProjects(body);
      await client.searchProjects(body);
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('serves a second identical request from the cache', async () => {
      const fetch = mockFetch(() => projectsFixture);
      const client = reporter(fetch, { cache: new ResponseCache() });
      const a = await client.searchProjects(body);
      const b = await client.searchProjects(structuredClone(body));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(b).toEqual(a);
    });

    it('treats bodies with different key order as the same request', async () => {
      const fetch = mockFetch(() => ({ results: [] }));
      const client = reporter(fetch, { cache: new ResponseCache() });
      await client.searchProjects(body);
      await client.searchProjects({
        sort_order: 'desc',
        sort_field: 'fiscal_year',
        limit: 10,
        offset: 0,
        criteria: { org_states: ['NM'], fiscal_years: [2024] },
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('fetches again for a different body, and keeps projects and publications apart', async () => {
      const fetch = mockFetch(() => ({ results: [] }));
      const client = reporter(fetch, { cache: new ResponseCache() });
      await client.searchProjects(body);
      await client.searchProjects({ ...body, offset: 10 });
      await client.searchProjects({ ...body, criteria: { ...body.criteria, org_states: ['AZ'] } });
      await client.searchPublications(body);
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('does not let callers mutate cached responses', async () => {
      const fetch = mockFetch(() => ({ meta: { total: 1 }, results: [{ appl_id: 1 }] }));
      const client = reporter(fetch, { cache: new ResponseCache() });
      const first = await client.searchProjects(body);
      first.results.push({ appl_id: 2 });
      const second = await client.searchProjects(body);
      second.results[0].appl_id = 999;
      const third = await client.searchProjects(body);
      expect(third.results).toEqual([{ appl_id: 1 }]);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not cache failed (bad-shape) responses', async () => {
      let n = 0;
      const fetch = mockFetch(() => (++n === 1 ? {} : { results: [] }));
      const client = reporter(fetch, { cache: new ResponseCache() });
      await expect(client.searchProjects(body)).rejects.toMatchObject({ code: 'API_ERROR' });
      await expect(client.searchProjects(body)).resolves.toEqual({ results: [] });
      expect(fetch).toHaveBeenCalledTimes(2);
    });
  });
});

// ---------------------------------------------------------------------------
describe('PubMedClient', () => {
  it('POSTs a form with db, retmode, tool and id to esummary.fcgi', async () => {
    const fetch = mockFetch(() => esummaryFixture);
    const out = await pubmed(fetch).summaries(FIXTURE_PMIDS.map(Number));

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi');
    expect(url).not.toContain('?');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = formOf(init);
    expect([...form.keys()].sort()).toEqual(['db', 'id', 'retmode', 'tool']);
    expect(form.get('db')).toBe('pubmed');
    expect(form.get('retmode')).toBe('json');
    expect(form.get('tool')).toBe('nih-reporter-mcp');
    expect(form.get('id')).toBe(FIXTURE_PMIDS.join(','));

    expect([...out.keys()]).toEqual(FIXTURE_PMIDS);
    expect(out.get('22642909').title).toMatch(/^Virus-like particle-induced protection/);
  });

  it('never sends api_key or email unless configured', async () => {
    const fetch = mockFetch(() => esummaryFixture);
    await pubmed(fetch, { apiKey: '', email: '' }).summaries([22642909]);
    await pubmed(fetch, { apiKey: undefined, email: undefined }).summaries([22642909]);
    for (const [url, init] of fetch.mock.calls) {
      const form = formOf(init);
      expect(form.has('api_key')).toBe(false);
      expect(form.has('email')).toBe(false);
      expect(url).not.toMatch(/api_key|email/);
    }
  });

  it('sends api_key and email in the POST body (not the URL) when configured', async () => {
    const fetch = mockFetch(() => esummaryFixture);
    await pubmed(fetch, { apiKey: 'KEY123', email: 'ops@example.org', tool: 'custom-tool' }).summaries([22642909]);
    const [url, init] = fetch.mock.calls[0];
    const form = formOf(init);
    expect(form.get('api_key')).toBe('KEY123');
    expect(form.get('email')).toBe('ops@example.org');
    expect(form.get('tool')).toBe('custom-tool');
    expect(url).not.toContain('KEY123');
    expect(url).not.toContain('ops@example.org');
  });

  it('sends only api_key when only api_key is configured', async () => {
    const fetch = mockFetch(() => esummaryFixture);
    await pubmed(fetch, { apiKey: 'KEY123' }).summaries([22642909]);
    const form = formOf(fetch.mock.calls[0][1]);
    expect(form.get('api_key')).toBe('KEY123');
    expect(form.has('email')).toBe(false);
  });

  it('splits more than 200 ids into batches of at most 200', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => String(10_000_000 + i));
    const fetch = mockFetch((_url, init) => esummaryFor(formOf(init).get('id').split(',')));
    const out = await pubmed(fetch).summaries(ids);

    const batches = fetch.mock.calls.map(([, init]) => formOf(init).get('id').split(','));
    expect(batches.map((b) => b.length)).toEqual([200, 200, 50]);
    expect(batches.flat()).toEqual(ids);
    expect(out.size).toBe(450);
    expect(out.get('10000449').title).toBe('Title 10000449');
  });

  it('sends exactly 200 ids in a single request', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => String(1 + i));
    const fetch = mockFetch((_url, init) => esummaryFor(formOf(init).get('id').split(',')));
    await pubmed(fetch).summaries(ids);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('deduplicates ids and drops non-numeric ones', async () => {
    const fetch = mockFetch((_url, init) => esummaryFor(formOf(init).get('id').split(',')));
    const out = await pubmed(fetch).summaries([5, '5', 5.0, 'abc', '12a', -3, '', ' 7', 7, '0x10', 1.5, null]);
    expect(formOf(fetch.mock.calls[0][1]).get('id')).toBe('5,7');
    expect([...out.keys()]).toEqual(['5', '7']);
  });

  it('makes no request when no valid ids remain', async () => {
    const fetch = mockFetch(() => esummaryFixture);
    const out = await pubmed(fetch).summaries(['abc', -1, '']);
    expect(out.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect((await pubmed(fetch).summaries([])).size).toBe(0);
  });

  it('only returns requested ids, even if the response contains others', async () => {
    // The fixture also contains uid "1", which was not requested here.
    const out = await pubmed(mockFetch(() => esummaryFixture)).summaries(['22642909']);
    expect([...out.keys()]).toEqual(['22642909']);
  });

  it('skips per-uid errors and keeps the other summaries', async () => {
    const fetch = mockFetch(() =>
      esummaryFor(['111', '222'], { 222: { uid: '222', error: 'cannot get document summary' } }),
    );
    const out = await pubmed(fetch).summaries(['111', '222', '333']); // 333 absent from the response
    expect([...out.keys()]).toEqual(['111']);
  });

  it.each([
    ['a top-level error', { error: 'Too many UIDs in request. Maximum number of UIDs is 500 for JSON format output.' }, /Too many UIDs/],
    ['esummaryresult', { header: {}, esummaryresult: ['Empty id list - nothing todo'] }, /Empty id list - nothing todo/],
    ['esummaryresult with several messages', { esummaryresult: ['A', 'B'] }, /A; B/],
    ['a result without uids', { result: { 123: {} } }, /unexpected response/],
    ['an empty object', {}, /unexpected response/],
  ])('throws API_ERROR for HTTP 200 with %s', async (_label, payload, message) => {
    const client = pubmed(mockFetch(() => payload));
    const err = await client.summaries(['123']).catch((e) => e);
    expect(err).toBeInstanceOf(NIHReporterError);
    expect(err.code).toBe('API_ERROR');
    expect(err.message).toMatch(/^PubMed ESummary failed: /);
    expect(err.message).toMatch(message);
  });

  it('reuses cached summaries and only fetches missing ids', async () => {
    const fetch = mockFetch((_url, init) => esummaryFor(formOf(init).get('id').split(',')));
    const client = pubmed(fetch, { cache: new ResponseCache() });

    const first = await client.summaries(['1', '2']);
    expect(first.size).toBe(2);
    const second = await client.summaries([2, 1]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(second.get('1')).toEqual(first.get('1'));

    const third = await client.summaries(['1', '3']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(formOf(fetch.mock.calls[1][1]).get('id')).toBe('3');
    expect([...third.keys()].sort()).toEqual(['1', '3']);
  });

  it('does not cache per-uid errors', async () => {
    let call = 0;
    const fetch = mockFetch(() =>
      ++call === 1 ? esummaryFor(['9'], { 9: { uid: '9', error: 'cannot get document summary' } }) : esummaryFor(['9']),
    );
    const client = pubmed(fetch, { cache: new ResponseCache() });
    expect((await client.summaries(['9'])).size).toBe(0);
    expect((await client.summaries(['9'])).size).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('enriches all fixture PMIDs from the real ESummary fixture', async () => {
    const out = await pubmed(mockFetch(() => esummaryFixture)).summaries(publicationsFixture.results.map((r) => r.pmid));
    expect(out.size).toBe(5);
    for (const pmid of FIXTURE_PMIDS) expect(out.get(pmid).title).toBeTruthy();
  });
});

describe('normalizeSummary', () => {
  const doc = (uid) => esummaryFixture.result[uid];

  it('maps an ESummary fixture document exactly', () => {
    expect(normalizeSummary(doc('22642909'))).toEqual({
      title: 'Virus-like particle-induced protection against MRSA pneumonia is dependent on IL-13 and enhancement of phagocyte function.',
      journal: 'The American journal of pathology',
      journal_abbreviation: 'Am J Pathol',
      pub_date: '2012 Jul',
      pub_year: 2012,
      volume: '181',
      issue: '1',
      pages: '196-210',
      authors: [
        'Rynda-Apple A',
        'Dobrinen E',
        'McAlpine M',
        'Read A',
        'Harmsen A',
        'Richert LE',
        'Calverley M',
        'Pallister K',
        'Voyich J',
        'Wiley JA',
        'Johnson B',
        'Young M',
        'Douglas T',
        'Harmsen AG',
      ],
      doi: '10.1016/j.ajpath.2012.03.018',
      pmcid: 'PMC3388150', // from idtype "pmc", not the "pmc-id: ...;" pmcid string
      pub_types: ['Evaluation Study', 'Journal Article', 'Research Support, N.I.H., Extramural', "Research Support, Non-U.S. Gov't"],
      has_abstract: true,
    });
  });

  it('normalizes empty issue / pages to null (eLife record)', () => {
    const s = normalizeSummary(doc('30024376'));
    expect(s.issue).toBeNull();
    expect(s.pages).toBeNull();
    expect(s.volume).toBe('7');
    expect(s.journal).toBe('eLife');
    expect(s.pub_year).toBe(2018);
    expect(s.authors).toEqual(['Salinas VH', 'Ranganathan R']);
  });

  it('takes pub_year from sortpubdate (pubdate "2018" vs sortpubdate "2018/01/18")', () => {
    expect(normalizeSummary(doc('32995509')).pub_year).toBe(2018);
    expect(normalizeSummary(doc('39793560')).pub_year).toBe(2025);
  });

  it('picks pmcid from idtype "pmc" when a manuscript id is also present', () => {
    expect(normalizeSummary(doc('39793560')).pmcid).toBe('PMC11924917');
  });

  it('handles a record without a PMC id or abstract (uid 1)', () => {
    const s = normalizeSummary(doc('1'));
    expect(s.pmcid).toBeNull();
    expect(s.doi).toBe('10.1016/0006-2944(75)90147-7'); // from articleids; elocationid is empty
    expect(s.has_abstract).toBe(false); // attributes: []
    expect(s.pub_year).toBe(1975);
  });

  it('falls back to elocationid for the DOI when articleids has none', () => {
    const base = structuredClone(doc('22642909'));
    base.articleids = base.articleids.filter((a) => a.idtype !== 'doi');
    expect(normalizeSummary(base).doi).toBe('10.1016/j.ajpath.2012.03.018');
    base.elocationid = 'pii: e123. doi: 10.1000/xyz.42';
    expect(normalizeSummary(base).doi).toBe('10.1000/xyz.42');
    base.elocationid = 'pii: e123';
    expect(normalizeSummary(base).doi).toBeNull();
    delete base.elocationid;
    expect(normalizeSummary(base).doi).toBeNull();
  });

  it('prefers the articleids DOI over elocationid', () => {
    const base = structuredClone(doc('22642909'));
    base.elocationid = 'doi: 10.9999/other';
    expect(normalizeSummary(base).doi).toBe('10.1016/j.ajpath.2012.03.018');
  });

  it('falls back to pubdate for pub_year, then null', () => {
    expect(normalizeSummary({ pubdate: '2019 Sep 16' }).pub_year).toBe(2019);
    expect(normalizeSummary({ pubdate: 'Spring' }).pub_year).toBeNull();
    expect(normalizeSummary({}).pub_year).toBeNull();
  });

  it('keeps only authtype "Author" names', () => {
    const s = normalizeSummary({
      authors: [
        { name: 'Doe J', authtype: 'Author' },
        { name: 'Consortium X', authtype: 'CollectiveName' },
      ],
    });
    expect(s.authors).toEqual(['Doe J']);
  });

  it('is null-safe on an empty document', () => {
    expect(normalizeSummary({})).toEqual({
      title: null,
      journal: null,
      journal_abbreviation: null,
      pub_date: null,
      pub_year: null,
      volume: null,
      issue: null,
      pages: null,
      authors: [],
      doi: null,
      pmcid: null,
      pub_types: [],
      has_abstract: null, // attributes absent -> unknown
    });
  });

  it('uses source as journal when fulljournalname is missing', () => {
    expect(normalizeSummary({ source: 'Cell' })).toMatchObject({ journal: 'Cell', journal_abbreviation: 'Cell' });
  });
});

// ---------------------------------------------------------------------------
describe('ICiteClient', () => {
  const FL = 'pmid,year,citation_count,relative_citation_ratio,nih_percentile,expected_citations_per_year,is_research_article,is_clinical';
  const row = (pmid, extra = {}) => ({
    pmid: Number(pmid),
    year: 2020,
    citation_count: 10,
    relative_citation_ratio: 1.5,
    nih_percentile: 60.1,
    expected_citations_per_year: 2.2,
    is_research_article: 'Yes',
    is_clinical: 'No',
    ...extra,
  });
  /** Echo iCite: one row per requested pmid. */
  const echo = (url) => ({ meta: {}, data: new URL(url).searchParams.get('pmids').split(',').map((p) => row(p)) });

  it('GETs /pubs with pmids and the fl field list', async () => {
    const fetch = mockFetch(echo);
    const out = await icite(fetch).metrics([22642909, 30024376]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`https://icite.od.nih.gov/api/pubs?pmids=22642909,30024376&fl=${FL}`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(out.get('22642909')).toEqual({
      citation_count: 10,
      relative_citation_ratio: 1.5,
      nih_percentile: 60.1,
      expected_citations_per_year: 2.2,
      is_research_article: true,
      is_clinical: false,
    });
  });

  it('splits more than 300 PMIDs into batches of at most 300', async () => {
    const ids = Array.from({ length: 650 }, (_, i) => 30_000_000 + i);
    const fetch = mockFetch(echo);
    const out = await icite(fetch).metrics(ids);
    const batches = fetch.mock.calls.map(([url]) => new URL(url).searchParams.get('pmids').split(','));
    expect(batches.map((b) => b.length)).toEqual([300, 300, 50]);
    expect(batches.flat()).toEqual(ids.map(String));
    expect(out.size).toBe(650);
  });

  it("drops rows for PMIDs that were not requested (iCite's default result set)", async () => {
    // Simulate iCite ignoring the pmids parameter and returning its first rows.
    const fetch = mockFetch(() => ({ data: [row(1), row(2), row(3), row(22642909)] }));
    const out = await icite(fetch).metrics(['22642909', '31527666']);
    expect([...out.keys()]).toEqual(['22642909']);
  });

  it('returns nothing when iCite returns only its default set', async () => {
    const fetch = mockFetch(() => ({ data: Array.from({ length: 1000 }, (_, i) => row(i + 1)) }));
    const out = await icite(fetch).metrics([39793560]);
    expect(out.size).toBe(0);
  });

  it('filters invalid PMIDs and makes no request when none remain', async () => {
    const fetch = mockFetch(echo);
    const out = await icite(fetch).metrics(['abc', 0, '0', -1, '1234567890', 1.5, '', ' 12', null]);
    expect(out.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('deduplicates and sends only valid PMIDs', async () => {
    const fetch = mockFetch(echo);
    await icite(fetch).metrics([5, '5', 'x', 123456789, -2]);
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('pmids')).toBe('5,123456789');
  });

  it.each([
    ['Yes', true],
    ['yes', true],
    [true, true],
    ['No', false],
    ['no', false],
    [false, false],
    [undefined, null],
    [null, null],
    ['maybe', null],
    [1, null],
  ])('normalizes boolean %j -> %j', async (value, expected) => {
    const fetch = mockFetch(() => ({ data: [row(7, { is_research_article: value, is_clinical: value })] }));
    const m = (await icite(fetch).metrics([7])).get('7');
    expect(m.is_research_article).toBe(expected);
    expect(m.is_clinical).toBe(expected);
  });

  it('nulls missing metrics and keeps zeros', async () => {
    const fetch = mockFetch(() => ({ data: [{ pmid: 7, citation_count: 0 }] }));
    expect((await icite(fetch).metrics([7])).get('7')).toEqual({
      citation_count: 0,
      relative_citation_ratio: null,
      nih_percentile: null,
      expected_citations_per_year: null,
      is_research_article: null,
      is_clinical: null,
    });
  });

  it('tolerates a response without data', async () => {
    expect((await icite(mockFetch(() => ({}))).metrics([7])).size).toBe(0);
  });

  it('reuses cached metrics and only fetches missing PMIDs', async () => {
    const fetch = mockFetch(echo);
    const client = icite(fetch, { cache: new ResponseCache() });
    await client.metrics([1, 2]);
    await client.metrics(['2', '1']);
    expect(fetch).toHaveBeenCalledTimes(1);
    const out = await client.metrics([2, 3]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new URL(fetch.mock.calls[1][0]).searchParams.get('pmids')).toBe('3');
    expect([...out.keys()].sort()).toEqual(['2', '3']);
  });

  it('honours a custom baseURL without a trailing slash', async () => {
    const fetch = mockFetch(echo);
    await icite(fetch, { baseURL: 'https://icite.test/api/' }).metrics([1]);
    expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/icite\.test\/api\/pubs\?pmids=1&fl=/);
  });
});
