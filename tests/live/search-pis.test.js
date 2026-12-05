/**
 * LIVE: search_pis against the real API.
 */
import { describe, expect, it } from 'vitest';
import { KNOWN, callTool, searchAwards, useLiveSuite } from './helpers.js';

useLiveSuite('search_pis');

const findProfile = (res, id) => res.investigators.find((i) => i.profile_id === id);

describe('name forms', () => {
  it('"Christopher Abbott" finds profile 10603393 with the R33MH125126 portfolio', async () => {
    const res = await callTool('search_pis', { pi_name: 'Christopher Abbott' });
    expect(res.request.pi_names).toEqual([{ any_name: 'Christopher Abbott' }]);
    expect(res.meta.complete).toBe(true);
    const abbott = findProfile(res, KNOWN.piProfileId);
    expect(abbott).toBeDefined();
    expect(abbott.name).toMatch(/Christopher C Abbott/i);
    expect(abbott.core_projects).toContain(KNOWN.coreProjectNum);
    expect(abbott.organizations).toContain(KNOWN.orgExact);
    expect(abbott.fiscal_years).toEqual(expect.arrayContaining([2023, 2024, 2025]));
    expect(abbott.total_award_amount).toBeGreaterThan(KNOWN.awardAmount);
    for (const inv of res.investigators) {
      expect(inv.name).toMatch(/christopher/i);
      expect(inv.name).toMatch(/abbott/i);
    }
  });

  it('"Abbott, Christopher" is sent as name parts and finds the same profile', async () => {
    const res = await callTool('search_pis', { pi_name: 'Abbott, Christopher' });
    expect(res.request.pi_names).toEqual([{ last_name: 'Abbott', first_name: 'Christopher' }]);
    expect(findProfile(res, KNOWN.piProfileId)).toBeDefined();
  });
});

describe('profile id', () => {
  it('pi_profile_id returns exactly that investigator; include_projects gives one summary per core project', async () => {
    const res = await callTool('search_pis', { pi_profile_id: KNOWN.piProfileId, include_projects: true });
    expect(res.meta.complete).toBe(true);
    expect(res.investigators).toHaveLength(1);
    const [inv] = res.investigators;
    expect(inv.profile_id).toBe(KNOWN.piProfileId);
    expect(inv.project_count).toBe(res.meta.scanned_project_records);
    const cores = inv.projects.map((p) => p.core_project_num);
    expect(new Set(cores).size).toBe(cores.length);
    expect(cores.sort()).toEqual([...inv.core_projects].sort());
    const r33 = inv.projects.find((p) => p.core_project_num === KNOWN.coreProjectNum);
    expect(r33.fiscal_year).toBeGreaterThanOrEqual(2025);
  });
});

describe('grouping and filters', () => {
  it('a shared last name is split into distinct investigators by profile id', async () => {
    const res = await callTool('search_pis', { pi_name: 'Abbott', fiscal_years: [2024] });
    expect(res.investigators.length).toBeGreaterThan(3);
    const ids = res.investigators.map((i) => i.profile_id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const inv of res.investigators) {
      expect(inv.name).toMatch(/abbott/i);
      expect(inv.fiscal_years).toEqual([2024]);
    }
    // Sorted by project count desc.
    for (let i = 1; i < res.investigators.length; i += 1) {
      expect(res.investigators[i - 1].project_count).toBeGreaterThanOrEqual(res.investigators[i].project_count);
    }
  });

  it('organization filter restricts the scanned records', async () => {
    const res = await callTool('search_pis', { pi_name: 'Abbott', organization: 'UNIVERSITY OF NEW MEXICO', org_states: ['nm'] });
    expect(res.request).toMatchObject({ org_names: ['UNIVERSITY OF NEW MEXICO'], org_states: ['NM'] });
    expect(findProfile(res, KNOWN.piProfileId)).toBeDefined();
    for (const inv of res.investigators) {
      for (const org of inv.organizations) {
        for (const word of ['UNIVERSITY', 'NEW', 'MEXICO']) expect(org).toContain(word);
      }
    }
  });

  it('subproject amounts are not double-counted when the PI also holds the parent award', async () => {
    // FY2024: this PI holds the P42 parent (1,724,714) and two of its subprojects (384,096 + 169,480).
    const pis = await callTool('search_pis', { pi_profile_id: KNOWN.p42ContactPiProfileId, fiscal_years: [2024] });
    const awards = await searchAwards({ pi_profile_ids: [KNOWN.p42ContactPiProfileId], fiscal_years: [2024] }, { limit: 200 });
    expect(pis.meta.complete).toBe(true);
    expect(pis.investigators).toHaveLength(1);
    const [inv] = pis.investigators;
    expect(inv.project_count).toBe(awards.meta.total);

    const parents = new Set(awards.results.filter((r) => !r.subproject_id).map((r) => `${r.core_project_num}|${r.fiscal_year}`));
    const expected = awards.results
      .filter((r) => !r.subproject_id || !parents.has(`${r.core_project_num}|${r.fiscal_year}`))
      .reduce((sum, r) => sum + (r.award_amount ?? 0), 0);
    const naive = awards.results.reduce((sum, r) => sum + (r.award_amount ?? 0), 0);
    const p42Subs = awards.results.filter((r) => r.core_project_num === KNOWN.p42 && r.subproject_id);
    expect(p42Subs.length).toBe(2);
    expect(inv.total_award_amount).toBe(expected);
    expect(naive - inv.total_award_amount).toBe(p42Subs.reduce((s, r) => s + r.award_amount, 0));
  });
});
