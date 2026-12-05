import { describe, expect, it, vi } from 'vitest';
import { scanProjects } from '../../src/api/paging.js';

const rec = (appl_id) => ({ appl_id, fiscal_year: 2024 });

function fakeReporter(pages, total) {
  return {
    searchProjects: vi.fn(async (body) => ({ meta: { total }, results: pages[body.offset / 500] ?? [] })),
  };
}

describe('scanProjects', () => {
  it('pages on the unique appl_id key, newest first', async () => {
    const reporter = fakeReporter([Array.from({ length: 500 }, (_, i) => rec(2000 - i)), [rec(1), rec(2)]], 502);
    const out = await scanProjects(reporter, { criteria: { fiscal_years: [2024] }, includeFields: ['ApplId'], maxRecords: 5000 });
    expect(reporter.searchProjects.mock.calls.map(([b]) => [b.offset, b.limit, b.sort_field, b.sort_order])).toEqual([
      [0, 500, 'appl_id', 'desc'],
      [500, 500, 'appl_id', 'desc'],
    ]);
    expect(reporter.searchProjects.mock.calls[0][0].include_fields).toEqual(['ApplId']);
    expect(out).toMatchObject({ total: 502, requests: 2, duplicates: 0 });
    expect(out.records).toHaveLength(502);
  });

  it('drops records repeated across pages and counts them', async () => {
    const page1 = Array.from({ length: 500 }, (_, i) => rec(i + 1));
    const page2 = [rec(500), rec(499), rec(1001)];
    const out = await scanProjects(fakeReporter([page1, page2], 503), { criteria: {}, maxRecords: 1000 });
    expect(out.duplicates).toBe(2);
    expect(out.records).toHaveLength(501);
    expect(new Set(out.records.map((r) => r.appl_id)).size).toBe(501);
  });

  it('stops at maxRecords with a trimmed last page and reports progress', async () => {
    const reporter = fakeReporter([Array.from({ length: 500 }, (_, i) => rec(i)), Array.from({ length: 200 }, (_, i) => rec(1000 + i))], 9000);
    const onPage = vi.fn();
    const out = await scanProjects(reporter, { criteria: {}, maxRecords: 700, onPage });
    expect(reporter.searchProjects.mock.calls.map(([b]) => b.limit)).toEqual([500, 200]);
    expect(onPage.mock.calls.map(([p]) => p)).toEqual([
      { fetched: 500, total: 9000 },
      { fetched: 700, total: 9000 },
    ]);
    expect(out.records).toHaveLength(700);
  });

  it('passes the caller signal and keeps the last known total when meta.total is missing', async () => {
    const signal = new AbortController().signal;
    const reporter = { searchProjects: vi.fn(async () => ({ meta: {}, results: [rec(1)] })) };
    const out = await scanProjects(reporter, { criteria: {}, maxRecords: 10, signal });
    expect(reporter.searchProjects.mock.calls[0][1]).toEqual({ signal });
    expect(out.total).toBe(0);
  });
});
