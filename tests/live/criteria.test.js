/**
 * LIVE: every search_awards criterion is applied by the real NIH RePORTER API.
 *
 * Pattern: run a filtered search through the MCP client (whole stack), assert
 * the filter actually narrowed the result set (vs. a baseline) AND that every
 * returned record satisfies the filter. The API silently ignores malformed or
 * unknown criteria and then returns the whole database, so "narrower than the
 * baseline" catches a dropped filter and the record predicate catches a wrong one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { INT32_MAX } from '../../src/schemas/criteria.js';
import { KNOWN, NM_2024, expectNarrower, searchAwards, upper, useLiveSuite } from './helpers.js';

useLiveSuite('criteria');

const lc = (s) => String(s ?? '').toLowerCase();
const applIds = (res) => res.results.map((r) => r.appl_id);

let baseline; // NM, FY2024

beforeAll(async () => {
  // Lowercase state: also proves org_states is uppercased client-side (the API is case-sensitive).
  baseline = await searchAwards({ org_states: ['nm'], fiscal_years: [2024] }, { limit: 100 });
  expect(baseline.request.org_states).toEqual(['NM']);
  expect(baseline.meta.total).toBeGreaterThan(100);
  for (const r of baseline.results) {
    expect(r.org_state).toBe('NM');
    expect(r.fiscal_year).toBe(2024);
  }
});

describe('text_search', () => {
  it('operator "and" restricted to titles: every title contains every word', async () => {
    const res = await searchAwards(
      { text_search: { query: 'electroconvulsive amplitude', operator: 'and', fields: ['projecttitle'] } },
      { limit: 100 },
    );
    expect(res.request.advanced_text_search).toEqual({
      operator: 'and',
      search_field: 'projecttitle',
      search_text: 'electroconvulsive amplitude',
    });
    expect(res.meta.total).toBeGreaterThan(0);
    expect(res.meta.total).toBeLessThan(100);
    for (const r of res.results) {
      expect(lc(r.title)).toContain('electroconvulsive');
      expect(lc(r.title)).toContain('amplitude');
    }
    expect(res.results.map((r) => r.core_project_num)).toContain(KNOWN.coreProjectNum);
  });

  it('operator "or" matches any word and widens the "and" result', async () => {
    const criteria = (operator) => ({
      fiscal_years: [2024],
      text_search: { query: 'electroconvulsive titration', operator, fields: ['projecttitle'] },
    });
    const and = await searchAwards(criteria('and'), { limit: 1 });
    const or = await searchAwards(criteria('or'), { limit: 100 });
    expect(or.meta.total).toBeGreaterThan(and.meta.total);
    for (const r of or.results) {
      expect(/electroconvulsive|titration/.test(lc(r.title)), r.title).toBe(true);
    }
  });

  it('operator "advanced" with a quoted phrase over all fields (title, abstract, terms)', async () => {
    const res = await searchAwards(
      { fiscal_years: [2024], text_search: { query: '"amplitude titration" AND electroconvulsive', operator: 'advanced' } },
      { limit: 25, detail: 'full' },
    );
    expect(res.request.advanced_text_search.search_field).toBe('all');
    expect(res.meta.total).toBeGreaterThan(0);
    expect(res.meta.total).toBeLessThan(50);
    for (const r of res.results) {
      const text = lc([r.title, r.abstract, r.public_health_relevance, ...r.terms, ...r.preferred_terms].join(' '));
      expect(text).toMatch(/amplitude[\s-]+titration/);
      expect(text).toContain('electroconvulsive');
    }
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('fields restriction: title-only matches are a subset of all-field matches', async () => {
    const all = await searchAwards({ ...NM_2024, text_search: { query: 'depression' } }, { limit: 1 });
    const titleOnly = await searchAwards({ ...NM_2024, text_search: { query: 'depression', fields: ['projecttitle'] } }, { limit: 100 });
    expectNarrower(all, baseline);
    expect(titleOnly.meta.total).toBeGreaterThan(0);
    expect(titleOnly.meta.total).toBeLessThan(all.meta.total);
    for (const r of titleOnly.results) expect(lc(r.title)).toContain('depression');
  });
});

describe('people', () => {
  it('pi_names "Christopher Abbott" and "Abbott, Christopher C" both find profile 10603393', async () => {
    const sent = {
      'Christopher Abbott': [{ any_name: 'Christopher Abbott' }],
      // any_name containing a comma matches nothing, so "Last, First M" is split into name parts.
      'Abbott, Christopher C': [{ last_name: 'Abbott', first_name: 'Christopher', middle_name: 'C' }],
    };
    for (const name of Object.keys(sent)) {
      const res = await searchAwards({ fiscal_years: [2024], pi_names: [name] }, { limit: 50, detail: 'full' });
      expect(res.request.pi_names).toEqual(sent[name]);
      expect(res.meta.total, name).toBeGreaterThan(0);
      expect(res.meta.total, name).toBeLessThan(50);
      for (const r of res.results) {
        const ok = r.principal_investigators.some((p) => /abbott/i.test(p.last_name ?? p.name) && /christopher/i.test(p.name));
        expect(ok, `${name}: ${r.project_num} ${r.pi_names}`).toBe(true);
      }
      const profiles = res.results.flatMap((r) => r.principal_investigators.map((p) => p.profile_id));
      expect(profiles, name).toContain(KNOWN.piProfileId);
      expect(applIds(res), name).toContain(KNOWN.applId);
    }
  });

  it('pi_profile_ids: every record lists that profile', async () => {
    const res = await searchAwards({ pi_profile_ids: [KNOWN.piProfileId] }, { limit: 100, detail: 'full' });
    expect(res.meta.total).toBeGreaterThanOrEqual(3);
    for (const r of res.results) {
      expect(r.principal_investigators.map((p) => p.profile_id)).toContain(KNOWN.piProfileId);
    }
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('po_names: every record has a matching program officer', async () => {
    const res = await searchAwards({ fiscal_years: [2024], po_names: ['Jovier Evans'] }, { limit: 50, detail: 'full' });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) {
      const ok = r.program_officers.some((po) => /jovier/i.test(po.name) && /evans/i.test(po.name));
      expect(ok, `${r.project_num}: ${JSON.stringify(r.program_officers)}`).toBe(true);
    }
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('multi_pi_only: every record has at least two PIs', async () => {
    const res = await searchAwards({ ...NM_2024, multi_pi_only: true }, { limit: 100 });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.pi_names.length, r.project_num).toBeGreaterThanOrEqual(2);
  });
});

describe('organizations', () => {
  it('org_names matches every word case-insensitively; org_names_exact_match is exact', async () => {
    // NOTE: the API ANDs the words (any order / position), it is not a contiguous
    // substring match: "new mexico health" also matches "NEW MEXICO STATE DEPARTMENT OF HEALTH".
    const sub = await searchAwards({ ...NM_2024, org_names: ['new mexico health'] }, { limit: 100 });
    expectNarrower(sub, baseline);
    for (const r of sub.results) {
      for (const word of ['NEW', 'MEXICO', 'HEALTH']) expect(r.organization).toContain(word);
    }

    const exact = await searchAwards({ ...NM_2024, org_names_exact_match: [KNOWN.orgExact.toLowerCase()] }, { limit: 100 });
    expectNarrower(exact, baseline);
    expect(exact.meta.total).toBeLessThanOrEqual(sub.meta.total);
    for (const r of exact.results) expect(r.organization).toBe(KNOWN.orgExact);

    const partialExact = await searchAwards({ ...NM_2024, org_names_exact_match: ['NEW MEXICO HEALTH'] }, { limit: 1 });
    expect(partialExact.meta.total).toBe(0);
  });

  it('org_cities is a prefix match', async () => {
    const res = await searchAwards({ ...NM_2024, org_cities: ['albuq'] }, { limit: 100 });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.org_city).toMatch(/^albuq/i);
  });

  it('org_countries', async () => {
    const res = await searchAwards({ fiscal_years: [2024], org_countries: ['CANADA'] }, { limit: 100 });
    expect(res.meta.total).toBeGreaterThan(0);
    expect(res.meta.total).toBeLessThan(1000);
    for (const r of res.results) expect(r.org_country).toBe('CANADA');
  });

  it('cong_dists (uppercased client-side)', async () => {
    const res = await searchAwards({ ...NM_2024, cong_dists: ['nm-01'] }, { limit: 50, detail: 'full' });
    expect(res.request.cong_dists).toEqual(['NM-01']);
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.congressional_district).toBe('NM-01');
  });

  it('dept_types', async () => {
    const res = await searchAwards({ ...NM_2024, dept_types: ['PSYCHIATRY'] }, { limit: 50, detail: 'full' });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.organization_detail.department_type).toBe('PSYCHIATRY');
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('organization_type (case-insensitive)', async () => {
    const res = await searchAwards({ ...NM_2024, organization_type: ['schools of medicine'] }, { limit: 50, detail: 'full' });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(upper(r.organization_detail.organization_type)).toBe('SCHOOLS OF MEDICINE');
  });
});

describe('time', () => {
  it('fiscal_years; include_active_projects widens fiscal_years (union with active projects); alone it returns only active projects', async () => {
    const years = [2019, 2020];
    const fyOnly = await searchAwards({ org_states: ['NM'], fiscal_years: years }, { limit: 200 });
    expect(fyOnly.meta.total).toBeGreaterThan(baseline.meta.total);
    for (const r of fyOnly.results) expect(years).toContain(r.fiscal_year);

    const widened = await searchAwards({ org_states: ['NM'], fiscal_years: years, include_active_projects: true }, {
      limit: 100,
      sort: { field: 'fiscal_year', order: 'desc' },
    });
    expect(widened.meta.total).toBeGreaterThan(fyOnly.meta.total);
    for (const r of widened.results) expect(years.includes(r.fiscal_year) || r.is_active === true, `${r.project_num} FY${r.fiscal_year}`).toBe(true);
    expect(widened.results.some((r) => !years.includes(r.fiscal_year))).toBe(true);

    const activeOnly = await searchAwards({ org_states: ['NM'], include_active_projects: true }, { limit: 200 });
    expect(activeOnly.meta.total).toBeGreaterThan(0);
    for (const r of activeOnly.results) expect(r.is_active, r.project_num).toBe(true);
  });

  it('project_start_date range (inclusive to_date)', async () => {
    const res = await searchAwards({ org_states: ['NM'], project_start_date: { from_date: '2021-02-01', to_date: '2021-02-04' } }, { limit: 100 });
    expect(res.request.project_start_date).toEqual({ from_date: '2021-02-01', to_date: '2021-02-04T23:59:59' });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) {
      expect(r.project_start_date >= '2021-02-01' && r.project_start_date <= '2021-02-04', r.project_start_date).toBe(true);
    }
    expect(res.results.map((r) => r.core_project_num)).toContain(KNOWN.coreProjectNum);
  });

  it('project_end_date single day', async () => {
    const res = await searchAwards({ org_states: ['NM'], project_end_date: { from_date: '2026-01-31', to_date: '2026-01-31' } }, { limit: 100 });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) expect(r.project_end_date).toBe('2026-01-31');
    expect(res.results.map((r) => r.core_project_num)).toContain(KNOWN.coreProjectNum);
  });

  it('award_notice_date single day', async () => {
    const res = await searchAwards({ org_states: ['NM'], award_notice_date: { from_date: '2024-01-12', to_date: '2024-01-12' } }, { limit: 50, detail: 'full' });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) expect(r.award.award_notice_date).toBe('2024-01-12');
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('date_added same-day range includes records added later that day (to_date sent as T23:59:59)', async () => {
    // 10771306 was added 2024-02-03T16:18:44; a midnight to_date would miss it.
    const res = await searchAwards({ org_states: ['NM'], date_added: { from_date: '2024-02-03', to_date: '2024-02-03' } }, { limit: 100, detail: 'full' });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) expect(r.date_added).toBe('2024-02-03');
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('newly_added_projects_only: only records from the latest weekly load', async () => {
    const newest = await searchAwards({ fiscal_years: [2025, 2026, 2027] }, { limit: 1, detail: 'full', sort: { field: 'date_added', order: 'desc' } });
    const newly = await searchAwards({ newly_added_projects_only: true }, { limit: 25, detail: 'full', sort: { field: 'date_added', order: 'asc' } });
    expect(newly.meta.total).toBeGreaterThan(0);
    expect(newly.meta.total).toBeLessThan(newest.meta.total);
    const latest = Date.parse(newest.results[0].date_added);
    for (const r of newly.results) {
      // Every "newly added" record is from the most recent data load(s): within 2 weeks of the newest record.
      expect(latest - Date.parse(r.date_added), `${r.project_num} added ${r.date_added}`).toBeLessThanOrEqual(14 * 86_400_000);
    }
  });
});

describe('funding', () => {
  let adminTotal;

  it('agencies (default agency_match admin): every record is administered by the IC', async () => {
    const res = await searchAwards({ ...NM_2024, agencies: ['nimh'] }, { limit: 100 });
    expect(res.request.agencies).toEqual(['NIMH']);
    expect(res.request.is_agency_admin).toBeUndefined();
    expect(res.request.is_agency_funding).toBeUndefined();
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.agency_ic_admin).toBe('NIMH');
    adminTotal = res.meta.total;
  });

  it('agency_match "funding": every record is funded (in part) by the IC', async () => {
    const res = await searchAwards({ ...NM_2024, agencies: ['NIMH'], agency_match: 'funding' }, { limit: 100, detail: 'full' });
    expect(res.request).toMatchObject({ is_agency_admin: false, is_agency_funding: true });
    expectNarrower(res, baseline);
    for (const r of res.results) {
      expect(r.funding.ic_fundings.map((f) => f.ic), r.project_num).toContain('NIMH');
    }
  });

  it('agency_match "admin_or_funding": admin OR funding IC, at least as many as admin only', async () => {
    const res = await searchAwards({ ...NM_2024, agencies: ['NIMH'], agency_match: 'admin_or_funding' }, { limit: 100, detail: 'full' });
    expect(res.request).toMatchObject({ is_agency_admin: true, is_agency_funding: true });
    expectNarrower(res, baseline);
    expect(res.meta.total).toBeGreaterThanOrEqual(adminTotal);
    for (const r of res.results) {
      const ok = r.agency.admin_ic === 'NIMH' || r.funding.ic_fundings.some((f) => f.ic === 'NIMH');
      expect(ok, r.project_num).toBe(true);
    }
  });

  it('activity_codes (uppercased)', async () => {
    const res = await searchAwards({ ...NM_2024, activity_codes: ['r01'] }, { limit: 100 });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.activity_code).toBe('R01');
  });

  it('award_types', async () => {
    const res = await searchAwards({ ...NM_2024, award_types: ['1'] }, { limit: 50, detail: 'full' });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.award.application_type, r.project_num).toBe('1');
  });

  it('funding_mechanism', async () => {
    const res = await searchAwards({ ...NM_2024, funding_mechanism: ['TR'] }, { limit: 50, detail: 'full' });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.funding.mechanism_code, r.project_num).toBe('TR');
  });

  it('award_amount_range with only min_amount: max filled with INT32_MAX and applied', async () => {
    const res = await searchAwards({ ...NM_2024, award_amount_range: { min_amount: 1_000_000 } }, { limit: 100 });
    expect(res.request.award_amount_range).toEqual({ min_amount: 1_000_000, max_amount: INT32_MAX });
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.award_amount).toBeGreaterThanOrEqual(1_000_000);
  });

  it('award_amount_range with only max_amount: min filled with 0 and applied', async () => {
    const res = await searchAwards({ ...NM_2024, award_amount_range: { max_amount: 100_000 } }, { limit: 100 });
    expect(res.request.award_amount_range).toEqual({ min_amount: 0, max_amount: 100_000 });
    expectNarrower(res, baseline);
    for (const r of res.results) {
      expect(r.award_amount).not.toBeNull();
      expect(r.award_amount).toBeLessThanOrEqual(100_000);
    }
  });

  it('award_amount_range with both bounds (inclusive)', async () => {
    const res = await searchAwards({ ...NM_2024, award_amount_range: { min_amount: KNOWN.awardAmount, max_amount: KNOWN.awardAmount } }, { limit: 50 });
    expect(res.meta.total).toBeGreaterThan(0);
    for (const r of res.results) expect(r.award_amount).toBe(KNOWN.awardAmount);
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('opportunity_numbers', async () => {
    const res = await searchAwards({ opportunity_numbers: [KNOWN.opportunity] }, { limit: 100, detail: 'full' });
    expect(res.meta.total).toBeGreaterThan(0);
    expect(res.meta.total).toBeLessThan(200);
    for (const r of res.results) expect(r.award.opportunity_number).toBe(KNOWN.opportunity);
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('spending_categories: match_all requires every category, otherwise any', async () => {
    const all = await searchAwards({ ...NM_2024, spending_categories: { values: [89, 31], match_all: true } }, { limit: 50, detail: 'full' });
    const any = await searchAwards({ ...NM_2024, spending_categories: { values: [89, 31] } }, { limit: 100, detail: 'full' });
    expect(any.request.spending_categories).toEqual({ values: [89, 31], match_all: false });
    expectNarrower(all, baseline);
    expectNarrower(any, baseline);
    expect(all.meta.total).toBeLessThan(any.meta.total);
    for (const r of all.results) {
      expect(r.spending_category_ids).toContain(89);
      expect(r.spending_category_ids).toContain(31);
    }
    for (const r of any.results) {
      expect(r.spending_category_ids.includes(89) || r.spending_category_ids.includes(31), r.project_num).toBe(true);
    }
    expect(applIds(all)).toContain(KNOWN.applId);
  });

  it('covid_response (case-sensitive codes)', async () => {
    const regcv = await searchAwards({ org_states: ['NM'], covid_response: ['Reg-CV'] }, { limit: 50, detail: 'full' });
    expect(regcv.meta.total).toBeGreaterThan(0);
    expect(regcv.meta.total).toBeLessThan(500);
    for (const r of regcv.results) expect(r.funding.covid_response, r.project_num).toContain('Reg-CV');
  });

  it('multi_year_award_only (sent as multi_year_award_flag)', async () => {
    const res = await searchAwards({ ...NM_2024, multi_year_award_only: true }, { limit: 50, detail: 'full' });
    expect(res.request.multi_year_award_flag).toBe(true);
    expectNarrower(res, baseline);
    for (const r of res.results) expect(r.award.multiyear_award, r.project_num).toBe(true);
  });
});

describe('identifiers and subprojects', () => {
  it('project_nums: core number returns every fiscal year of that core project', async () => {
    const res = await searchAwards({ project_nums: [KNOWN.coreProjectNum] }, { limit: 50 });
    expect(res.meta.total).toBeGreaterThanOrEqual(3);
    for (const r of res.results) expect(r.core_project_num).toBe(KNOWN.coreProjectNum);
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('project_nums: full number returns exactly that record', async () => {
    const res = await searchAwards({ project_nums: [KNOWN.projectNum] }, { limit: 10 });
    expect(res.meta.total).toBe(1);
    expect(res.results[0]).toMatchObject({ appl_id: KNOWN.applId, project_num: KNOWN.projectNum, fiscal_year: 2024, award_amount: KNOWN.awardAmount });
  });

  it('project_nums: trailing wildcard', async () => {
    const res = await searchAwards({ project_nums: ['R33MH12512*'] }, { limit: 100 });
    expect(res.meta.total).toBeGreaterThanOrEqual(3);
    expect(res.meta.total).toBeLessThan(100);
    for (const r of res.results) expect(r.core_project_num).toMatch(/^R33MH12512/);
    expect(applIds(res)).toContain(KNOWN.applId);
  });

  it('appl_ids: exactly the requested records', async () => {
    const res = await searchAwards({ appl_ids: [KNOWN.applId, KNOWN.p42ParentApplId2024] }, { limit: 10 });
    expect(res.meta.total).toBe(2);
    expect(applIds(res).sort()).toEqual([KNOWN.applId, KNOWN.p42ParentApplId2024].sort());
  });

  it('exclude_subprojects / sub_project_only split a multi-project award; subproject amounts sum to the parent', async () => {
    const base = { project_nums: [KNOWN.p42], fiscal_years: [2024] };
    const parent = await searchAwards({ ...base, exclude_subprojects: true }, { limit: 50 });
    const subs = await searchAwards({ ...base, sub_project_only: true }, { limit: 50 });
    expect(parent.meta.total).toBe(1);
    expect(parent.results[0]).toMatchObject({ appl_id: KNOWN.p42ParentApplId2024, subproject_id: null, award_amount: KNOWN.p42ParentAmount2024 });
    expect(subs.meta.total).toBe(KNOWN.p42Subprojects2024);
    for (const r of subs.results) {
      expect(r.subproject_id).not.toBeNull();
      expect(r.core_project_num).toBe(KNOWN.p42);
    }
    expect(subs.results.reduce((sum, r) => sum + r.award_amount, 0)).toBe(KNOWN.p42ParentAmount2024);
  });
});
