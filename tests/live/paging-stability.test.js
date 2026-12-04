/**
 * LIVE: behaviors added after the independent review.
 * - Multi-page scans and default search_awards paging order by appl_id
 *   (unique), so consecutive pages never overlap.
 * - get_publications completes PMIDs whose link rows straddle a page boundary.
 * - Full project numbers given as core_project_nums are converted to cores.
 */
import { describe, expect, it } from 'vitest';
import { NM_2024, callTool, callToolError, searchAwards, useLiveSuite } from './helpers.js';

useLiveSuite('paging-stability');

describe('stable default paging', () => {
  it('search_awards without a sort defaults to appl_id desc and pages are disjoint and descending', async () => {
    const p1 = await searchAwards(NM_2024, { limit: 50 });
    expect(p1.meta.sort).toBe('appl_id desc (default)');
    const p2 = await searchAwards(NM_2024, { offset: 50, limit: 50 });
    const a = p1.results.map((r) => r.appl_id);
    const b = p2.results.map((r) => r.appl_id);
    expect(a).toEqual([...a].sort((x, y) => y - x));
    expect(Math.max(...b)).toBeLessThan(Math.min(...a));
  });

  it('summarize_awards over two pages reports no duplicate records', async () => {
    const sc = await callTool('summarize_awards', { criteria: { fiscal_years: [2024], activity_codes: ['R21'] }, group_by: ['admin_ic'], max_records: 1000 });
    expect(sc.meta.analyzed_records).toBe(1000);
    expect(sc.meta.requests_made).toBe(2);
    expect(sc.meta.note ?? '').not.toMatch(/duplicate/);
  });
});

describe('get_publications boundaries and normalization', () => {
  it('a PMID linked to many projects keeps all of its links even when the page cuts through its rows', async () => {
    // PMID 22642909 has 9 link rows (docs/research). With limit 1 the page holds one row only.
    const sc = await callTool('get_publications', { criteria: { pmids: [22642909] }, pagination: { limit: 1 }, enrich: false });
    expect(sc.publications).toHaveLength(1);
    expect(sc.publications[0].core_project_nums.length).toBeGreaterThanOrEqual(5);
  });

  it('a full project number in core_project_nums matches like its core', async () => {
    const sc = await callTool('get_publications', { criteria: { core_project_nums: ['5R01GM123456-06'] }, pagination: { limit: 5 }, enrich: false });
    expect(sc.meta.total).toBeGreaterThan(0);
    expect(sc.request.core_project_nums).toEqual(['R01GM123456']);
  });

  it('search_pis rejects a name with no letters before calling the API', async () => {
    const err = await callToolError('search_pis', { pi_name: ',' });
    expect(err.message).toMatch(/Input validation error/);
  });
});
