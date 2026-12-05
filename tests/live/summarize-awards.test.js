/**
 * LIVE: summarize_awards totals agree with the records search_awards returns.
 */
import { describe, expect, it } from 'vitest';
import { KNOWN, NM_2024, callTool, searchAwards, useLiveSuite } from './helpers.js';

useLiveSuite('summarize_awards');

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** Fetch every record for criteria via search_awards paging (500 per page). */
async function allRecords(criteria) {
  const records = [];
  let offset = 0;
  for (;;) {
    const page = await searchAwards(criteria, { offset, limit: 500, sort: { field: 'appl_id', order: 'asc' } });
    records.push(...page.results);
    if (page.meta.next_offset === null) return { total: page.meta.total, records };
    offset = page.meta.next_offset;
  }
}

describe('NM FY2024', () => {
  it('totals equal the sum over the same record set from search_awards (subprojects excluded by default)', async () => {
    const summary = await callTool('summarize_awards', {
      criteria: NM_2024,
      group_by: ['fiscal_year', 'admin_ic', 'organization', 'activity_code'],
      top_n: 100,
    });
    const { total, records } = await allRecords({ ...NM_2024, exclude_subprojects: true });
    expect(records).toHaveLength(total);
    expect(records.every((r) => r.subproject_id === null)).toBe(true);

    expect(summary.request.exclude_subprojects).toBe(true);
    expect(summary.meta).toMatchObject({ matching_records: total, analyzed_records: total, complete: true, requests_made: Math.ceil(total / 500) });
    expect(summary.meta.note).toMatch(/Subprojects excluded/);

    const amounts = records.map((r) => r.award_amount).filter((a) => Number.isFinite(a));
    expect(summary.totals).toMatchObject({
      project_records: total,
      total_award_amount: sum(amounts),
      records_without_amount: total - amounts.length,
      unique_core_projects: new Set(records.map((r) => r.core_project_num).filter(Boolean)).size,
      unique_organizations: new Set(records.map((r) => r.organization).filter(Boolean)).size,
      mean_award_amount: Math.round(sum(amounts) / amounts.length),
    });

    const { groups } = summary;
    expect(groups.fiscal_year).toEqual([
      { key: '2024', label: null, project_count: total, total_award_amount: sum(amounts), share_of_funding: 1 },
    ]);
    for (const dim of ['admin_ic', 'activity_code']) {
      expect(sum(groups[dim].map((g) => g.project_count)), dim).toBe(total);
      expect(sum(groups[dim].map((g) => g.total_award_amount)), dim).toBe(sum(amounts));
      expect(sum(groups[dim].map((g) => g.share_of_funding)), dim).toBeCloseTo(1, 2);
      for (let i = 1; i < groups[dim].length; i += 1) {
        expect(groups[dim][i - 1].total_award_amount).toBeGreaterThanOrEqual(groups[dim][i].total_award_amount);
      }
    }
    // Per-group amounts match a direct aggregation of the search_awards records.
    const nimh = groups.admin_ic.find((g) => g.key === 'NIMH');
    const nimhRecords = records.filter((r) => r.agency_ic_admin === 'NIMH');
    expect(nimh).toMatchObject({ project_count: nimhRecords.length, total_award_amount: sum(nimhRecords.map((r) => r.award_amount ?? 0)) });
    expect(nimh.label).toBe('National Institute of Mental Health');
    const unm = groups.organization.find((g) => g.key === KNOWN.orgExact);
    expect(unm.project_count).toBe(records.filter((r) => r.organization === KNOWN.orgExact).length);
    expect(unm.label).toBe('ALBUQUERQUE, NM');
  });

  it('max_records below the match count: complete=false with an explanatory note', async () => {
    const res = await callTool('summarize_awards', { criteria: NM_2024, max_records: 100 });
    expect(res.meta).toMatchObject({ analyzed_records: 100, complete: false, requests_made: 1 });
    expect(res.meta.matching_records).toBeGreaterThan(100);
    expect(res.meta.note).toMatch(/Analyzed the 100 newest \(by application ID\) of [\d,]+ matching records/);
    expect(res.totals.project_records).toBe(100);
  });
});

describe('grouping and subprojects', () => {
  it('fiscal_year groups are complete and ordered by year', async () => {
    const res = await callTool('summarize_awards', {
      criteria: { org_states: ['NM'], fiscal_years: [2022, 2023, 2024], activity_codes: ['R01'] },
      group_by: ['fiscal_year', 'org_state'],
    });
    expect(res.meta.complete).toBe(true);
    expect(res.groups.fiscal_year.map((g) => g.key)).toEqual(['2022', '2023', '2024']);
    expect(sum(res.groups.fiscal_year.map((g) => g.project_count))).toBe(res.totals.project_records);
    expect(sum(res.groups.fiscal_year.map((g) => g.total_award_amount))).toBe(res.totals.total_award_amount);
    expect(sum(res.groups.fiscal_year.map((g) => g.share_of_funding))).toBeCloseTo(1, 3);
    expect(res.groups.org_state).toEqual([
      expect.objectContaining({ key: 'NM', project_count: res.totals.project_records, share_of_funding: 1 }),
    ]);
  });

  it('a multi-project award is counted once by default; exclude_subprojects=false double counts it', async () => {
    const criteria = { project_nums: [KNOWN.p42], fiscal_years: [2024] };
    const byDefault = await callTool('summarize_awards', { criteria, group_by: ['fiscal_year'] });
    expect(byDefault.totals).toMatchObject({ project_records: 1, total_award_amount: KNOWN.p42ParentAmount2024 });

    const withSubs = await callTool('summarize_awards', { criteria: { ...criteria, exclude_subprojects: false }, group_by: ['fiscal_year'] });
    expect(withSubs.meta.note).toBeUndefined();
    expect(withSubs.request.exclude_subprojects).toBeUndefined();
    expect(withSubs.totals).toMatchObject({ project_records: 1 + KNOWN.p42Subprojects2024, total_award_amount: 2 * KNOWN.p42ParentAmount2024 });
  });
});
