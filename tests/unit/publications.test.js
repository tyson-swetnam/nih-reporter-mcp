/**
 * Unit tests for src/api/publications.js: merging RePORTER publication link
 * rows by PMID, PubMed / iCite enrichment, and core project number parsing.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { findPublications, toCoreProjectNum } from '../../src/api/publications.js';
import { PubMedClient } from '../../src/api/pubmed-client.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const publicationsFixture = fixture('publications-R01GM123456.json');
const esummaryFixture = fixture('esummary.json');

/** Stub RePORTER client returning a fixed publications response. */
const stubReporter = (response) => ({ searchPublications: vi.fn(async () => structuredClone(response)) });

const linkResponse = (rows, total = rows.length) => ({
  meta: { search_id: null, total, offset: 0, limit: rows.length, sort_field: 'pmid', sort_order: 'desc', properties: {} },
  results: rows,
  facet_results: [],
});

// One PMID (1001) funded by two projects (and a duplicated row), plus noise.
const MERGE_ROWS = [
  { coreproject: 'R01GM123456', pmid: 1001, applid: 11 },
  { coreproject: 'R01AI000001', pmid: 1001, applid: 22 },
  { coreproject: 'R01GM123456', pmid: 1001, applid: 11 },
  { coreproject: 'R01GM123456', pmid: 1002, applid: 11 },
  { coreproject: null, pmid: 1003, applid: null },
  { coreproject: 'R01GM123456', pmid: 'not-a-pmid', applid: 11 },
  { coreproject: 'R01GM123456', pmid: '1004', applid: 33 },
];

const baseParams = { criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 25 };

describe('findPublications: request', () => {
  it('sends criteria/offset/limit with sort_field "pmid" and default order desc', async () => {
    const reporter = stubReporter(linkResponse([]));
    await findPublications({ reporter }, baseParams);
    expect(reporter.searchPublications).toHaveBeenCalledTimes(1);
    const [body] = reporter.searchPublications.mock.calls[0];
    expect(body).toEqual({ criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 25, sort_field: 'pmid', sort_order: 'desc' });
  });

  it('passes sortOrder and the abort signal through', async () => {
    const reporter = stubReporter(linkResponse([]));
    const signal = new AbortController().signal;
    await findPublications({ reporter }, { ...baseParams, offset: 50, limit: 10, sortOrder: 'asc', signal });
    const [body, options] = reporter.searchPublications.mock.calls[0];
    expect(body).toMatchObject({ offset: 50, limit: 10, sort_field: 'pmid', sort_order: 'asc' });
    expect(options.signal).toBe(signal);
  });

  it('propagates RePORTER errors', async () => {
    const reporter = { searchPublications: vi.fn(async () => Promise.reject(new Error('boom'))) };
    await expect(findPublications({ reporter }, baseParams)).rejects.toThrow('boom');
  });
});

describe('findPublications: merging link rows', () => {
  it('merges duplicate PMIDs across projects, dedupes projects/appl_ids and skips invalid pmids', async () => {
    const { meta, publications } = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS, 40)) }, baseParams);

    expect(publications).toEqual([
      {
        pmid: 1001,
        core_project_nums: ['R01GM123456', 'R01AI000001'],
        appl_ids: [11, 22],
        pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/1001/',
      },
      { pmid: 1002, core_project_nums: ['R01GM123456'], appl_ids: [11], pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/1002/' },
      { pmid: 1003, core_project_nums: [], appl_ids: [], pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/1003/' },
      { pmid: 1004, core_project_nums: ['R01GM123456'], appl_ids: [33], pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/1004/' },
    ]);

    expect(meta).toEqual({
      total: 40, // link rows in RePORTER, not unique PMIDs
      offset: 0,
      limit: 25,
      returned: MERGE_ROWS.length,
      has_more: true,
      next_offset: MERGE_ROWS.length,
      unique_pmids_in_page: 4,
      enriched: false,
    });
  });

  it('maps the real R01GM123456 fixture (5 unique PMIDs, order preserved)', async () => {
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(publicationsFixture) },
      { ...baseParams, limit: 5 },
    );
    expect(publications.map((p) => p.pmid)).toEqual([22642909, 30024376, 32995509, 39793560, 31527666]);
    expect(publications.every((p) => p.core_project_nums.join() === 'R01GM123456' && p.appl_ids.join() === '9988475')).toBe(true);
    expect(meta).toMatchObject({ total: 17, returned: 5, has_more: true, next_offset: 5, unique_pmids_in_page: 5, enriched: false });
  });

  it('adds the result-window note for very large publication sets', async () => {
    const { meta } = await findPublications(
      { reporter: stubReporter(linkResponse([{ coreproject: 'R01X', pmid: 1, applid: 1 }], 25_000)) },
      { ...baseParams, offset: 9_999, limit: 1 },
    );
    expect(meta.next_offset).toBeNull();
    expect(meta.has_more).toBe(true);
    expect(meta.note).toMatch(/first 10,000 of 25,000/);
  });

  it('handles an empty page without calling enrichment services', async () => {
    const pubmed = { summaries: vi.fn() };
    const icite = { metrics: vi.fn() };
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse([], 0)), pubmed, icite },
      { ...baseParams, citationMetrics: true },
    );
    expect(publications).toEqual([]);
    expect(meta).toMatchObject({ total: 0, returned: 0, has_more: false, next_offset: null, unique_pmids_in_page: 0, enriched: false });
    expect(meta).not.toHaveProperty('enrichment_error');
    expect(pubmed.summaries).not.toHaveBeenCalled();
    expect(icite.metrics).not.toHaveBeenCalled();
  });
});

describe('findPublications: enrichment', () => {
  it('enriches with PubMed metadata (real PubMedClient + ESummary fixture)', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(esummaryFixture), { status: 200 }));
    const pubmed = new PubMedClient({ fetch, rateLimiter: { acquire: async () => {} }, sleep: async () => {} });
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(publicationsFixture), pubmed },
      { ...baseParams, limit: 5 },
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(fetch.mock.calls[0][1].body).get('id')).toBe('22642909,30024376,32995509,39793560,31527666');
    expect(meta.enriched).toBe(true);
    expect(meta).not.toHaveProperty('enrichment_error');
    const first = publications[0];
    expect(first).toMatchObject({
      pmid: 22642909,
      core_project_nums: ['R01GM123456'],
      appl_ids: [9988475],
      pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/22642909/',
      title: 'Virus-like particle-induced protection against MRSA pneumonia is dependent on IL-13 and enhancement of phagocyte function.',
      journal: 'The American journal of pathology',
      pub_year: 2012,
      doi: '10.1016/j.ajpath.2012.03.018',
      pmcid: 'PMC3388150',
      has_abstract: true,
    });
    expect(publications.find((p) => p.pmid === 39793560)).toMatchObject({ journal: 'Cell', pub_year: 2025 });
    expect(publications.some((p) => 'citation_metrics' in p)).toBe(false);
  });

  it('passes unique PMIDs and the signal to PubMed; missing summaries get title null', async () => {
    const signal = new AbortController().signal;
    const pubmed = { summaries: vi.fn(async () => new Map([['1001', { title: 'Known', journal: 'J' }]])) };
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed },
      { ...baseParams, signal },
    );
    expect(pubmed.summaries).toHaveBeenCalledWith([1001, 1002, 1003, 1004], { signal });
    expect(meta.enriched).toBe(true);
    expect(publications[0]).toMatchObject({ pmid: 1001, title: 'Known', journal: 'J', core_project_nums: ['R01GM123456', 'R01AI000001'] });
    expect(publications[1]).toMatchObject({ pmid: 1002, title: null });
  });

  it('does not let PubMed fields overwrite the link fields', async () => {
    const pubmed = { summaries: vi.fn(async () => new Map([['1002', { title: 'T' }]])) };
    const { publications } = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed }, baseParams);
    expect(publications[1]).toEqual({
      pmid: 1002,
      core_project_nums: ['R01GM123456'],
      appl_ids: [11],
      pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/1002/',
      title: 'T',
    });
  });

  it('still returns the publications when PubMed fails, with enrichment_error', async () => {
    const pubmed = { summaries: vi.fn(async () => Promise.reject(new Error('PubMed ESummary failed: Too many UIDs'))) };
    const { meta, publications } = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed }, baseParams);
    expect(publications.map((p) => p.pmid)).toEqual([1001, 1002, 1003, 1004]);
    expect(publications[0]).not.toHaveProperty('title');
    expect(meta.enriched).toBe(false);
    expect(meta.enrichment_error).toBe('PubMed metadata unavailable: PubMed ESummary failed: Too many UIDs');
  });

  it('skips PubMed when enrich is false or no PubMed client is configured', async () => {
    const pubmed = { summaries: vi.fn() };
    const r1 = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed }, { ...baseParams, enrich: false });
    expect(pubmed.summaries).not.toHaveBeenCalled();
    expect(r1.meta.enriched).toBe(false);
    expect(r1.meta).not.toHaveProperty('enrichment_error');

    const r2 = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS)) }, baseParams);
    expect(r2.meta.enriched).toBe(false);
    expect(r2.meta).not.toHaveProperty('enrichment_error');
  });

  it('does not call iCite unless citationMetrics is requested', async () => {
    const icite = { metrics: vi.fn() };
    const { publications } = await findPublications({ reporter: stubReporter(linkResponse(MERGE_ROWS)), icite }, baseParams);
    expect(icite.metrics).not.toHaveBeenCalled();
    expect(publications[0]).not.toHaveProperty('citation_metrics');
  });

  it('adds iCite metrics when requested; PMIDs without metrics get null', async () => {
    const signal = new AbortController().signal;
    const metrics = { citation_count: 3, relative_citation_ratio: 0.9, nih_percentile: 40, expected_citations_per_year: 1, is_research_article: true, is_clinical: false };
    const icite = { metrics: vi.fn(async () => new Map([['1002', metrics]])) };
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse(MERGE_ROWS)), icite },
      { ...baseParams, enrich: false, citationMetrics: true, signal },
    );
    expect(icite.metrics).toHaveBeenCalledWith([1001, 1002, 1003, 1004], { signal });
    expect(publications.find((p) => p.pmid === 1002).citation_metrics).toEqual(metrics);
    expect(publications.find((p) => p.pmid === 1001).citation_metrics).toBeNull();
    expect(meta).not.toHaveProperty('enrichment_error');
  });

  it('treats iCite as optional: citationMetrics without a client is not an error', async () => {
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse(MERGE_ROWS)) },
      { ...baseParams, citationMetrics: true },
    );
    expect(meta).not.toHaveProperty('enrichment_error');
    expect(publications[0]).not.toHaveProperty('citation_metrics');
  });

  it('reports an iCite failure but keeps PubMed enrichment', async () => {
    const pubmed = { summaries: vi.fn(async () => new Map([['1001', { title: 'T1' }]])) };
    const icite = { metrics: vi.fn(async () => Promise.reject(new Error('iCite down'))) };
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed, icite },
      { ...baseParams, citationMetrics: true },
    );
    expect(meta.enriched).toBe(true);
    expect(meta.enrichment_error).toBe('iCite citation metrics unavailable: iCite down');
    expect(publications[0].title).toBe('T1');
  });

  it('joins PubMed and iCite failures', async () => {
    const pubmed = { summaries: vi.fn(async () => Promise.reject(new Error('p'))) };
    const icite = { metrics: vi.fn(async () => Promise.reject(new Error('i'))) };
    const { meta, publications } = await findPublications(
      { reporter: stubReporter(linkResponse(MERGE_ROWS)), pubmed, icite },
      { ...baseParams, citationMetrics: true },
    );
    expect(meta.enrichment_error).toBe('PubMed metadata unavailable: p | iCite citation metrics unavailable: i');
    expect(publications).toHaveLength(4);
  });
});

describe('toCoreProjectNum', () => {
  it.each([
    ['5R01GM123456-06', 'R01GM123456'],
    ['3R44DE031461-03S1', 'R44DE031461'],
    ['1ZIDBC012090-03', 'ZIDBC012090'],
    ['5IK2RX004298-02', 'IK2RX004298'],
    ['R01GM123456-06A1S1', 'R01GM123456'],
    ['1R01GM123456-01A1', 'R01GM123456'],
    ['5U54MD007586-38', 'U54MD007586'],
    ['4R33MH125126-03', 'R33MH125126'],
    ['5R01GM123456', 'R01GM123456'],
    ['R01GM123456', 'R01GM123456'], // core numbers pass through
    ['ZIAHL006037', 'ZIAHL006037'],
    ['5r01gm123456-06', 'R01GM123456'], // lower-case
    ['  5R01GM123456-06  ', 'R01GM123456'], // whitespace
  ])('%j -> %j', (input, expected) => {
    expect(toCoreProjectNum(input)).toBe(expected);
  });

  it.each([
    ['HHSN271201200034C', 'contract number'],
    ['75N95019C00012', 'contract number'],
    ['N01AI12345', 'contract-like, short serial'],
    ['R01GM1234*', 'trailing wildcard'],
    ['*GM123456', 'leading wildcard'],
    ['R01GM12345', '5-digit serial'],
    ['R01GM1234567', '7-digit serial'],
    ['12R01GM123456-01', 'two-digit type prefix'],
    ['R01-GM123456', 'misplaced hyphen'],
    ['', 'empty'],
    [null, 'null'],
    [undefined, 'undefined'],
  ])('%j (%s) -> null', (input) => {
    expect(toCoreProjectNum(input)).toBeNull();
  });
});
