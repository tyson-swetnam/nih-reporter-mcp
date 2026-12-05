/**
 * LIVE: get_publications against NIH RePORTER + PubMed ESummary + iCite.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { KNOWN, callTool, useLiveSuite } from './helpers.js';

useLiveSuite('get_publications');

let full; // enriched + citation metrics, all 17 links of R01GM123456

beforeAll(async () => {
  full = await callTool('get_publications', {
    criteria: { core_project_nums: [KNOWN.pubCore] },
    pagination: { offset: 0, limit: 25 },
    include_citation_metrics: true,
  });
});

describe('by core project number', () => {
  it('returns all link rows, merged into unique PMIDs', () => {
    expect(full.request).toEqual({ core_project_nums: [KNOWN.pubCore] });
    expect(full.meta).toMatchObject({ total: KNOWN.pubCoreLinks, offset: 0, returned: KNOWN.pubCoreLinks, has_more: false, next_offset: null });
    const pmids = full.publications.map((p) => p.pmid);
    expect(new Set(pmids).size).toBe(pmids.length);
    expect(full.meta.unique_pmids_in_page).toBe(pmids.length);
    expect(pmids.length).toBeGreaterThan(0);
    expect(pmids.length).toBeLessThanOrEqual(KNOWN.pubCoreLinks);
    for (const p of full.publications) {
      expect(p.core_project_nums).toContain(KNOWN.pubCore);
      expect(p.appl_ids.length).toBeGreaterThan(0);
      expect(p.pubmed_url).toBe(`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`);
    }
  });

  it('is sorted by PMID descending by default', () => {
    const pmids = full.publications.map((p) => p.pmid);
    expect([...pmids].sort((a, b) => b - a)).toEqual(pmids);
  });

  it('is enriched with PubMed titles, journals, authors, years and DOIs', () => {
    expect(full.meta.enriched).toBe(true);
    expect(full.meta.enrichment_error).toBeUndefined();
    for (const p of full.publications) {
      expect(typeof p.title, `pmid ${p.pmid}`).toBe('string');
      expect(p.title.length).toBeGreaterThan(5);
      expect(typeof p.journal).toBe('string');
      expect(p.pub_year).toBeGreaterThanOrEqual(2000);
      expect(Array.isArray(p.authors)).toBe(true);
    }
    const withDoi = full.publications.filter((p) => p.doi);
    expect(withDoi.length).toBeGreaterThan(full.publications.length / 2);
    for (const p of withDoi) expect(p.doi).toMatch(/^10\.\d{4,}\//);
    expect(full.publications.some((p) => p.authors.length > 0)).toBe(true);
  });

  it('adds iCite citation metrics', () => {
    const withMetrics = full.publications.filter((p) => p.citation_metrics);
    expect(withMetrics.length).toBeGreaterThan(full.publications.length / 2);
    for (const p of withMetrics) {
      expect(typeof p.citation_metrics.citation_count, `pmid ${p.pmid}`).toBe('number');
      expect(p.citation_metrics.citation_count).toBeGreaterThanOrEqual(0);
    }
    expect(withMetrics.some((p) => p.citation_metrics.citation_count > 0)).toBe(true);
  });
});

describe('other lookup forms', () => {
  it('lowercase core number, ascending sort: same PMIDs in reverse order', async () => {
    const asc = await callTool('get_publications', {
      criteria: { core_project_nums: [KNOWN.pubCore.toLowerCase()] },
      pagination: { offset: 0, limit: 25 },
      sort_order: 'asc',
      enrich: false,
    });
    expect(asc.request.core_project_nums).toEqual([KNOWN.pubCore]);
    expect(asc.meta.total).toBe(KNOWN.pubCoreLinks);
    expect(asc.meta.enriched).toBe(false);
    expect(asc.publications.map((p) => p.pmid)).toEqual(full.publications.map((p) => p.pmid).reverse());
    expect(asc.publications[0].title).toBeUndefined();
  });

  it('a full project number is converted to its core number', async () => {
    const res = await callTool('get_publications', { criteria: { project_nums: ['5R01GM123456-06'] }, pagination: { offset: 0, limit: 5 }, enrich: false });
    expect(res.request.core_project_nums).toEqual([KNOWN.pubCore]);
    expect(res.meta.total).toBe(KNOWN.pubCoreLinks);
    expect(res.publications.length).toBeGreaterThan(0);
  });

  it('pmids: only the requested publications', async () => {
    const wanted = full.publications.slice(0, 2).map((p) => p.pmid);
    const res = await callTool('get_publications', { criteria: { pmids: wanted.map(String) } });
    expect(res.request.pmids).toEqual(wanted);
    expect(res.publications.map((p) => p.pmid).sort()).toEqual([...wanted].sort());
    for (const p of res.publications) {
      expect(p.core_project_nums).toContain(KNOWN.pubCore);
      expect(p.title).toBe(full.publications.find((f) => f.pmid === p.pmid).title);
    }
  });

  it('appl_ids are resolved to their core project number', async () => {
    const applId = full.publications[0].appl_ids[0];
    const res = await callTool('get_publications', { criteria: { appl_ids: [applId] }, pagination: { offset: 0, limit: 5 }, enrich: false });
    expect(res.request.core_project_nums).toEqual([KNOWN.pubCore]);
    expect(res.meta.total).toBe(KNOWN.pubCoreLinks);
  });
});
