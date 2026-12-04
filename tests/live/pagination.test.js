/**
 * LIVE: pagination against the real API: next_offset chaining, last page,
 * the 500-record page size, and the offset+limit result windows (15,000
 * projects / 10,000 publications) enforced client-side without a request.
 */
import { describe, expect, it } from 'vitest';
import { ErrorCodes } from '../../src/utils/errors.js';
import { NM_2024, callToolError, reporter, requestCounts, searchAwards, useLiveSuite } from './helpers.js';

useLiveSuite('pagination');

const byAppl = { field: 'appl_id', order: 'asc' };

describe('search_awards paging', () => {
  it('next_offset chains to a disjoint, continuing page; the last page has no next_offset', async () => {
    const page1 = await searchAwards(NM_2024, { limit: 20, sort: byAppl });
    expect(page1.meta).toMatchObject({ offset: 0, limit: 20, returned: 20, has_more: true, next_offset: 20 });

    const page2 = await searchAwards(NM_2024, { offset: page1.meta.next_offset, limit: 20, sort: byAppl });
    expect(page2.meta).toMatchObject({ offset: 20, returned: 20, total: page1.meta.total, next_offset: 40 });
    const ids1 = page1.results.map((r) => r.appl_id);
    const ids2 = page2.results.map((r) => r.appl_id);
    expect(ids1.filter((id) => ids2.includes(id))).toEqual([]);
    expect(Math.min(...ids2)).toBeGreaterThan(Math.max(...ids1));

    const lastOffset = page1.meta.total - 5;
    const last = await searchAwards(NM_2024, { offset: lastOffset, limit: 20, sort: byAppl });
    expect(last.meta).toMatchObject({ offset: lastOffset, returned: 5, has_more: false, next_offset: null });
    expect(Math.min(...last.results.map((r) => r.appl_id))).toBeGreaterThan(Math.max(...ids2));
  });

  it('limit 500 returns a full page of 500', async () => {
    const res = await searchAwards({ org_states: ['CA'], fiscal_years: [2024] }, { limit: 500 });
    expect(res.meta.total).toBeGreaterThan(500);
    expect(res.results).toHaveLength(500);
    expect(res.meta).toMatchObject({ returned: 500, next_offset: 500, has_more: true });
    expect(new Set(res.results.map((r) => r.appl_id)).size).toBe(500);
  });

  it('the API serves the end of the 15,000-record window (offset 14,980, limit 20)', async () => {
    const res = await searchAwards({ fiscal_years: [2024] }, { offset: 14_980, limit: 20 });
    expect(res.meta.total).toBeGreaterThan(15_000);
    expect(res.results).toHaveLength(20);
    expect(res.meta.next_offset).toBeNull();
    expect(res.meta.has_more).toBe(true);
    expect(res.meta.note).toMatch(/first 15,000/);
  });

  it.each([
    [14_999, 1],
    [9_999, 2],
  ])('deep small pages answer quickly (offset %i, limit %i) because they are widened to 500 and sliced', async (offset, limit) => {
    // Verified live 2026-12: unwidened, offset >= 9,999 with limit 1-2 did not
    // answer within 150 s; widened requests answer in a few seconds.
    const started = performance.now();
    const res = await searchAwards({ fiscal_years: [2024] }, { offset, limit });
    expect(res.results).toHaveLength(limit);
    expect(res.meta.limit).toBe(limit);
    expect(performance.now() - started).toBeLessThan(45_000);
  });

  it('offset + limit beyond 15,000 is rejected before any request is made', async () => {
    const before = requestCounts.reporter;
    const err = await callToolError('search_awards', { criteria: { fiscal_years: [2024] }, pagination: { offset: 14_990, limit: 20 } });
    expect(err.message).toMatch(/15,000/);
    await expect(reporter.searchProjects({ criteria: { fiscal_years: [2024] }, offset: 14_999, limit: 2 })).rejects.toMatchObject({
      code: ErrorCodes.INVALID_PARAMS,
    });
    expect(requestCounts.reporter).toBe(before);
  });
});

describe('get_publications paging', () => {
  it('the publications API accepts offset 9,999 (window 10,000)', async () => {
    const res = await reporter.searchPublications({ criteria: { core_project_nums: ['R01GM*'] }, offset: 9_999, limit: 1, sort_field: 'pmid', sort_order: 'asc' });
    expect(res.meta.total).toBeGreaterThan(10_000);
    expect(res.results).toHaveLength(1);
  });

  it('offset + limit beyond 10,000 is rejected before any request is made', async () => {
    const before = requestCounts.reporter;
    const err = await callToolError('get_publications', { criteria: { core_project_nums: ['R01GM*'] }, pagination: { offset: 9_995, limit: 10 } });
    expect(err.message).toMatch(/10,000/);
    await expect((async () => reporter.searchPublications({ criteria: { core_project_nums: ['R01GM*'] }, offset: 9_999, limit: 2 }))()).rejects.toMatchObject({
      code: ErrorCodes.INVALID_PARAMS,
    });
    expect(requestCounts.reporter).toBe(before);
  });
});
