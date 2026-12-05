/**
 * LIVE: get_project against the real API.
 */
import { describe, expect, it } from 'vitest';
import { KNOWN, callTool, callToolError, useLiveSuite } from './helpers.js';

useLiveSuite('get_project');

function expectHistorySortedDesc(history) {
  for (let i = 1; i < history.length; i += 1) {
    expect(history[i - 1].fiscal_year).toBeGreaterThanOrEqual(history[i].fiscal_year);
  }
}

describe('lookup forms', () => {
  it('by full project number: that fiscal-year record plus the full history', async () => {
    const res = await callTool('get_project', { project_number: KNOWN.projectNum });
    expect(res.project).toMatchObject({
      appl_id: KNOWN.applId,
      project_num: KNOWN.projectNum,
      core_project_num: KNOWN.coreProjectNum,
      fiscal_year: 2024,
      award_amount: KNOWN.awardAmount,
      agency_ic_admin: 'NIMH',
      organization: KNOWN.orgExact,
      org_state: 'NM',
      subproject_id: null,
    });
    expect(res.project.abstract.length).toBeGreaterThan(200);
    expect(res.project.principal_investigators.map((p) => p.profile_id)).toContain(KNOWN.piProfileId);
    expect(res.project.program_officers.map((p) => p.name)).toContain('JOVIER D EVANS');
    expect(res.project.award).toMatchObject({ opportunity_number: KNOWN.opportunity, award_notice_date: '2024-01-12' });

    expect(res.fiscal_year_history.length).toBeGreaterThanOrEqual(3);
    expectHistorySortedDesc(res.fiscal_year_history);
    expect(res.fiscal_year_history.map((h) => h.appl_id)).toContain(KNOWN.applId);
    for (const h of res.fiscal_year_history) expect(h.project_num).toContain(KNOWN.coreProjectNum);
    expect(res.fiscal_year_history.map((h) => h.fiscal_year)).toEqual(expect.arrayContaining([2023, 2024, 2025]));
  });

  it('by core project number: the most recent fiscal year, history with every fiscal year', async () => {
    const res = await callTool('get_project', { project_number: KNOWN.coreProjectNum });
    const history = res.fiscal_year_history;
    expect(history.length).toBeGreaterThanOrEqual(3);
    expectHistorySortedDesc(history);
    expect(res.project.fiscal_year).toBe(history[0].fiscal_year);
    expect(res.project.fiscal_year).toBe(Math.max(...history.map((h) => h.fiscal_year)));
    expect(res.project.appl_id).toBe(history[0].appl_id);
    expect(history.map((h) => h.appl_id)).toContain(KNOWN.applId);
    expect(new Set(history.map((h) => h.appl_id)).size).toBe(history.length);
    expect(res.notes.join(' ')).toMatch(new RegExp(`matched ${history.length} fiscal-year records`));
  });

  it('by appl_id: exactly that record', async () => {
    const res = await callTool('get_project', { appl_id: KNOWN.applId });
    expect(res.project).toMatchObject({ appl_id: KNOWN.applId, project_num: KNOWN.projectNum, fiscal_year: 2024 });
    expect(res.fiscal_year_history.length).toBeGreaterThanOrEqual(3);
    expectHistorySortedDesc(res.fiscal_year_history);
    expect(res.notes).toEqual([]);
  });

  it('unknown project number -> NOT_FOUND tool error', async () => {
    const err = await callToolError('get_project', { project_number: 'R01ZZ999999' });
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toMatch(/R01ZZ999999/);
  });
});

describe('multi-project awards', () => {
  let subprojects;

  it('include_subprojects for the FY2024 P42 parent lists all 9 subprojects, summing to the parent award', async () => {
    const res = await callTool('get_project', { appl_id: KNOWN.p42ParentApplId2024, include_subprojects: true });
    expect(res.project).toMatchObject({ core_project_num: KNOWN.p42, fiscal_year: 2024, subproject_id: null, award_amount: KNOWN.p42ParentAmount2024 });
    expect(res.subprojects.count).toBe(KNOWN.p42Subprojects2024);
    expect(res.subprojects.items).toHaveLength(KNOWN.p42Subprojects2024);
    for (const s of res.subprojects.items) {
      expect(s.subproject_id).not.toBeNull();
      expect(s.core_project_num).toBe(KNOWN.p42);
      expect(s.fiscal_year).toBe(2024);
    }
    const ids = res.subprojects.items.map((s) => s.subproject_id);
    expect([...ids].sort()).toEqual(ids); // sorted by subproject_id asc
    expect(res.subprojects.items.reduce((sum, s) => sum + s.award_amount, 0)).toBe(KNOWN.p42ParentAmount2024);

    // History of the parent award only (no subproject rows).
    expect(res.fiscal_year_history.map((h) => h.appl_id)).toContain(KNOWN.p42ParentApplId2024);
    expect(res.fiscal_year_history.map((h) => h.appl_id)).not.toContain(res.subprojects.items[0].appl_id);
    expectHistorySortedDesc(res.fiscal_year_history);
    subprojects = res.subprojects.items;
  });

  it('a subproject appl_id returns the subproject, with include_subprojects ignored', async () => {
    const sub = subprojects?.[0];
    expect(sub, 'needs the previous test').toBeDefined();
    const res = await callTool('get_project', { appl_id: sub.appl_id, include_subprojects: true });
    expect(res.project).toMatchObject({ appl_id: sub.appl_id, subproject_id: sub.subproject_id, core_project_num: KNOWN.p42 });
    expect(res.subprojects).toBeUndefined();
    expect(res.notes.join(' ')).toMatch(/itself a subproject/);
    expect(res.fiscal_year_history.map((h) => h.appl_id)).toContain(sub.appl_id);
    // History rows belong to the same subproject, never to the parent award.
    expect(res.fiscal_year_history.map((h) => h.appl_id)).not.toContain(KNOWN.p42ParentApplId2024);
  });
});

describe('publications', () => {
  it('include_publications adds PubMed-enriched publications of the core project', async () => {
    const res = await callTool('get_project', { project_number: KNOWN.pubCore, include_publications: true, publication_limit: 5 });
    expect(res.project.core_project_num).toBe(KNOWN.pubCore);
    expect(res.publications.total).toBe(KNOWN.pubCoreLinks);
    expect(res.publications.returned).toBe(res.publications.items.length);
    expect(res.publications.items.length).toBeGreaterThan(0);
    expect(res.publications.items.length).toBeLessThanOrEqual(5);
    expect(res.publications.note).toBeUndefined();
    for (const p of res.publications.items) {
      expect(p.core_project_nums).toContain(KNOWN.pubCore);
      expect(typeof p.title).toBe('string');
      expect(p.title.length).toBeGreaterThan(5);
      expect(p.pubmed_url).toBe(`https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`);
    }
    const pmids = res.publications.items.map((p) => p.pmid);
    expect([...pmids].sort((a, b) => b - a)).toEqual(pmids);
    expect(res.notes.join(' ')).toMatch(new RegExp(`of ${KNOWN.pubCoreLinks} publication links`));
  });
});
