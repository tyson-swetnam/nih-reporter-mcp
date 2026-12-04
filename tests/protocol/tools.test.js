/**
 * Tool behaviour through the MCP protocol (client.callTool over
 * InMemoryTransport), asserting both the structured results and the exact
 * upstream requests (NIH RePORTER, PubMed ESummary, iCite) recorded by the
 * fake fetch.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  getProjectOutput,
  getPublicationsOutput,
  searchAwardsOutput,
  searchPIsOutput,
  summarizeAwardsOutput,
} from '../../src/schemas/outputs.js';
import { INT32_MAX } from '../../src/schemas/criteria.js';
import { SUMMARY_INCLUDE_FIELDS } from '../../src/tools/search-awards.js';
import {
  ESUMMARY_PATH,
  ICITE_PATH,
  PROJECTS_PATH,
  PUBLICATIONS_PATH,
  createTestServer,
  errorReply,
  fixture,
  fixtureReply,
  makePI,
  makeProject,
  pagedReply,
  reporterPage,
  resultText,
  routes,
  toolError,
} from './helpers.js';

let t;

async function setup(routeList = [], options = {}) {
  t = await createTestServer({ routes: routeList, ...options });
  return t;
}

afterEach(async () => {
  if (t) {
    // Every upstream request in these tests must hit a declared fake route.
    expect(t.fake.unmatched.map((r) => `${r.method} ${r.url}`)).toEqual([]);
    await t.close();
    t = undefined;
  }
});

/** Assert a successful result and return its validated structuredContent. */
function ok(result, schema) {
  expect(result.isError, resultText(result)).not.toBe(true);
  expect(result.structuredContent).toBeDefined();
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe('text');
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  const parsed = schema.safeParse(result.structuredContent);
  expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues, null, 2)).toBe(true);
  return result.structuredContent;
}

/** Assert an SDK input-validation failure (plain text, not JSON). */
function inputError(result, pattern) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  const text = resultText(result);
  expect(text).toContain('Input validation error');
  if (pattern) expect(text).toMatch(pattern);
  return text;
}

/** Hard-coded (not imported) so a broken SUMMARY_INCLUDE_FIELDS fails the test. */
const SUMMARY_FIELDS_LITERAL = [
  'ApplId',
  'ProjectNum',
  'CoreProjectNum',
  'SubprojectId',
  'ProjectTitle',
  'FiscalYear',
  'AwardAmount',
  'ActivityCode',
  'AgencyIcAdmin',
  'PrincipalInvestigators',
  'ContactPiName',
  'Organization',
  'ProjectStartDate',
  'ProjectEndDate',
  'IsActive',
  'ProjectDetailUrl',
];

const projectBodies = () => t.fake.byPath(PROJECTS_PATH).map((r) => r.body);
const publicationBodies = () => t.fake.byPath(PUBLICATIONS_PATH).map((r) => r.body);

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

const CORE_FIXTURE = 'projects-core-R33MH125126';
const SUMMARIZE_FIELDS = [
  'ApplId',
  'CoreProjectNum',
  'SubprojectId',
  'FiscalYear',
  'AwardAmount',
  'AgencyIcAdmin',
  'Organization',
  'OrganizationType',
  'ActivityCode',
  'MechanismCodeDc',
  'FundingMechanism',
  'PrincipalInvestigators',
];
const HISTORY_FIELDS = ['ApplId', 'ProjectNum', 'CoreProjectNum', 'SubprojectId', 'FiscalYear', 'AwardAmount', 'BudgetStart', 'BudgetEnd', 'IsActive'];

// ===========================================================================
// search_awards
// ===========================================================================

describe('search_awards', () => {
  it('without sort or text search, pages in a stable order (appl_id desc) and summaries are fully populated from include_fields', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    const sc = ok(await t.call('search_awards', { criteria: { project_nums: ['R33MH125126'] } }), searchAwardsOutput);
    expect(projectBodies()[0]).toMatchObject({ sort_field: 'appl_id', sort_order: 'desc', include_fields: SUMMARY_FIELDS_LITERAL });
    expect(sc.meta).toMatchObject({ sort: 'appl_id desc (default)', sorted_by_relevance: false });
    // The fake applies include_fields like RePORTER, so a missing field would show up as null here.
    const r = sc.results[0];
    const keys = ['appl_id', 'project_num', 'core_project_num', 'title', 'fiscal_year', 'award_amount', 'activity_code', 'agency_ic_admin'];
    keys.push('contact_pi', 'organization', 'org_state', 'project_start_date', 'project_end_date', 'is_active', 'reporter_url');
    for (const key of keys) expect(r[key], key).not.toBeNull();
    expect(r.pi_names.length).toBeGreaterThan(0);
  });

  it('summary mode: translates criteria to the verified RePORTER request and sends include_fields', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    const result = await t.call('search_awards', {
      criteria: {
        text_search: { query: '"deep brain stimulation"' },
        pi_names: ['Abbott, Christopher C'],
        org_states: ['nm'],
        fiscal_years: [2023, 2024, 2025],
        project_end_date: { to_date: '2026-12-31' },
        agencies: ['nimh'],
        agency_match: 'funding',
        activity_codes: ['r33'],
        award_amount_range: { min_amount: 100_000 },
      },
    });
    const sc = ok(result, searchAwardsOutput);

    const expectedCriteria = {
      advanced_text_search: { operator: 'and', search_field: 'all', search_text: '"deep brain stimulation"' },
      pi_names: [{ last_name: 'Abbott', first_name: 'Christopher', middle_name: 'C' }],
      org_states: ['NM'],
      fiscal_years: [2023, 2024, 2025],
      project_end_date: { to_date: '2026-12-31T23:59:59' },
      agencies: ['NIMH'],
      is_agency_admin: false,
      is_agency_funding: true,
      activity_codes: ['R33'],
      award_amount_range: { min_amount: 100_000, max_amount: INT32_MAX },
    };
    expect(projectBodies()).toEqual([
      { criteria: expectedCriteria, offset: 0, limit: 25, include_fields: SUMMARY_FIELDS_LITERAL },
    ]);
    expect(projectBodies()[0]).not.toHaveProperty('sort_field');
    expect(t.requests[0].contentType).toBe('application/json');
    expect(sc.request).toEqual(expectedCriteria);

    expect(sc.meta).toEqual({
      total: 3,
      offset: 0,
      limit: 25,
      returned: 3,
      has_more: false,
      next_offset: null,
      sort: null,
      sorted_by_relevance: true,
      reporter_search_url: 'https://reporter.nih.gov/search/3rQoRHu-EkaHltdb-R-pcw/projects',
    });
    expect(sc.results).toHaveLength(3);
    expect(sc.results[0]).toMatchObject({
      appl_id: 11010854,
      project_num: '5R33MH125126-05',
      core_project_num: 'R33MH125126',
      subproject_id: null,
      fiscal_year: 2025,
      award_amount: 549610,
      activity_code: 'R33',
      agency_ic_admin: 'NIMH',
      contact_pi: 'Christopher C Abbott',
      pi_names: ['Christopher C Abbott'],
      org_state: 'NM',
    });
    expect(sc.results[0].project_start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // summary records do not carry the long free-text fields
    expect(sc.results[0]).not.toHaveProperty('abstract');
  });

  it.each([
    ['admin', undefined],
    ['funding', { is_agency_admin: false, is_agency_funding: true }],
    ['admin_or_funding', { is_agency_admin: true, is_agency_funding: true }],
  ])('agency_match=%s maps to the agency flags without ever sending false+false', async (match, flags) => {
    await setup([routes.projects(reporterPage([]))]);
    ok(await t.call('search_awards', { criteria: { agencies: ['NCI'], agency_match: match } }), searchAwardsOutput);
    expect(projectBodies()[0].criteria).toEqual({ agencies: ['NCI'], ...(flags ?? {}) });
  });

  it('text search fields are de-duplicated into a comma-separated search_field; operator passes through', async () => {
    await setup([routes.projects(reporterPage([]))]);
    ok(
      await t.call('search_awards', {
        criteria: { text_search: { query: 'opioid OR fentanyl', operator: 'advanced', fields: ['abstracttext', 'projecttitle', 'abstracttext'] } },
      }),
      searchAwardsOutput,
    );
    expect(projectBodies()[0].criteria).toEqual({
      advanced_text_search: { operator: 'advanced', search_field: 'abstracttext,projecttitle', search_text: 'opioid OR fentanyl' },
    });
  });

  it('a one-sided max amount range gets min 0; congressional districts and flags are normalized', async () => {
    await setup([routes.projects(reporterPage([]))]);
    ok(
      await t.call('search_awards', {
        criteria: {
          award_amount_range: { max_amount: 50_000 },
          cong_dists: ['nm-01'],
          multi_year_award_only: true,
          exclude_subprojects: true,
          multi_pi_only: false,
          pi_names: ['Jane Smith', { last_name: 'Doe' }],
        },
      }),
      searchAwardsOutput,
    );
    expect(projectBodies()[0].criteria).toEqual({
      award_amount_range: { min_amount: 0, max_amount: 50_000 },
      cong_dists: ['NM-01'],
      multi_year_award_flag: true,
      exclude_subprojects: true,
      pi_names: [{ any_name: 'Jane Smith' }, { last_name: 'Doe' }],
    });
  });

  it('full mode with sort and pagination: maps the sort field, omits include_fields, returns detail records', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    const sc = ok(
      await t.call('search_awards', {
        criteria: { project_nums: ['R33MH125126'] },
        detail: 'full',
        sort: { field: 'admin_ic', order: 'asc' },
        pagination: { offset: 0, limit: 3 },
      }),
      searchAwardsOutput,
    );
    expect(projectBodies()).toEqual([
      { criteria: { project_nums: ['R33MH125126'] }, offset: 0, limit: 3, sort_field: 'agency_ic_admin.abbreviation', sort_order: 'asc' },
    ]);
    expect(sc.meta.sort).toBe('admin_ic asc');
    expect(sc.meta.sorted_by_relevance).toBe(false); // explicit sort overrides the API's relevance flag
    const first = sc.results[0];
    expect(typeof first.abstract).toBe('string');
    expect(first.abstract.length).toBeGreaterThan(100);
    expect(first.principal_investigators[0]).toMatchObject({ profile_id: 10603393, is_contact_pi: true });
    expect(first.funding).toMatchObject({ award_amount: 549610 });
    expect(Array.isArray(first.terms)).toBe(true);
  });

  it.each([
    ['award_amount', 'award_amount'],
    ['funding_mechanism', 'mechanism_code_dc'],
    ['pi_last_name', 'principal_investigators.last_name'],
    ['org_state', 'organization.org_state'],
  ])('sort %s -> sort_field %s, order defaults to desc', async (field, apiField) => {
    await setup([routes.projects(reporterPage([]))]);
    const sc = ok(await t.call('search_awards', { criteria: { fiscal_years: [2024] }, sort: { field } }), searchAwardsOutput);
    expect(projectBodies()[0]).toMatchObject({ sort_field: apiField, sort_order: 'desc' });
    expect(sc.meta.sort).toBe(`${field} desc`);
  });

  it('pagination meta: has_more and next_offset follow offset + returned', async () => {
    const dataset = Array.from({ length: 120 }, (_, i) => makeProject({ core: `R01GM${String(100000 + i)}` }));
    await setup([routes.projects(pagedReply(dataset))]);
    const sc = ok(await t.call('search_awards', { criteria: { org_states: ['NM'] }, pagination: { offset: 50, limit: 25 } }), searchAwardsOutput);
    expect(projectBodies()[0]).toMatchObject({ offset: 50, limit: 25 });
    expect(sc.meta).toMatchObject({ total: 120, offset: 50, limit: 25, returned: 25, has_more: true, next_offset: 75 });
    expect(sc.results.map((r) => r.core_project_num)).toEqual(dataset.slice(50, 75).map((r) => r.core_project_num));
  });

  it('beyond the 15,000 result window next_offset is null and a note explains why', async () => {
    const page = Array.from({ length: 25 }, () => makeProject());
    await setup([routes.projects(reporterPage(page, { total: 40_000, offset: 14_975, limit: 25 }))]);
    const sc = ok(await t.call('search_awards', { criteria: { fiscal_years: [2024] }, pagination: { offset: 14_975, limit: 25 } }), searchAwardsOutput);
    expect(sc.meta).toMatchObject({ total: 40_000, has_more: true, next_offset: null });
    expect(sc.meta.note).toMatch(/first 15,000 of 40,000/);
  });

  describe('input validation (no request is made)', () => {
    it.each([
      ['unknown root key', { criteria: { fiscal_years: [2024] }, offset: 0 }, /Unrecognized key/],
      ['unknown criteria key (typo)', { criteria: { fiscal_year: [2024] } }, /Unrecognized key: "fiscal_year"/],
      ['empty criteria', { criteria: {} }, /at least one search criterion/],
      ['only false flags', { criteria: { multi_pi_only: false } }, /at least one search criterion/],
      ['empty array', { criteria: { fiscal_years: [] } }, /fiscal_years/],
      ['state name instead of code', { criteria: { org_states: ['New Mexico'] } }, /2-letter postal code/],
      ['activity code of the wrong length', { criteria: { activity_codes: ['R1'] } }, /exactly 3 characters/],
      ['bad congressional district', { criteria: { cong_dists: ['NM-1'] } }, /NM-01/],
      ['empty amount range', { criteria: { award_amount_range: {} } }, /min_amount, max_amount, or both/],
      ['amount above int32', { criteria: { award_amount_range: { max_amount: INT32_MAX + 1 } } }, /max_amount/],
      ['inverted amount range', { criteria: { award_amount_range: { min_amount: 10, max_amount: 5 } } }, /min_amount must be <= max_amount/],
      ['agency_match without agencies', { criteria: { fiscal_years: [2024], agency_match: 'funding' } }, /agency_match requires agencies/],
      ['exclude + only subprojects', { criteria: { exclude_subprojects: true, sub_project_only: true } }, /cannot both be true/],
      ['unsupported sort field', { criteria: { fiscal_years: [2024] }, sort: { field: 'project_title' } }, /field/],
      ['offset + limit beyond the window', { criteria: { fiscal_years: [2024] }, pagination: { offset: 14_990, limit: 25 } }, /offset \+ limit cannot exceed 15,000/],
      ['limit above 500', { criteria: { fiscal_years: [2024] }, pagination: { limit: 501 } }, /limit/],
      ['bad date', { criteria: { project_start_date: { from_date: '2024/01/01' } } }, /from_date/],
      ['inverted date range', { criteria: { project_start_date: { from_date: '2024-02-01', to_date: '2024-01-01' } } }, /on or before/],
      ['leading wildcard', { criteria: { project_nums: ['*GM123456'] } }, /Leading wildcards/],
      ['unknown funding mechanism', { criteria: { funding_mechanism: ['XX'] } }, /funding_mechanism/],
    ])('%s', async (_label, args, pattern) => {
      await setup([routes.projects(reporterPage([]))]);
      inputError(await t.call('search_awards', args), pattern);
      expect(t.requests).toHaveLength(0);
    });
  });

  describe('API errors', () => {
    it('HTTP 400 with an HTML-escaped array body -> INVALID_PARAMS with the unescaped message, not retried', async () => {
      await setup([
        routes.projects(errorReply(400, ['Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT.', 'Can&#39;t parse &quot;x&quot; &lt;y&gt;'])),
      ]);
      const result = await t.call('search_awards', { criteria: { fiscal_years: [2024] } });
      expect(result.isError).toBe(true);
      const err = toolError(result);
      expect(err).toMatchObject({ code: 'INVALID_PARAMS', status: 400, retryable: false });
      expect(err.message).toContain('Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT.');
      expect(err.message).toContain('Can\'t parse "x" <y>');
      expect(err.message).not.toContain('&#39;');
      expect(t.requests).toHaveLength(1);
      expect(t.sleeps).toEqual([]);
    });

    it('HTTP 400 with a {message} body -> INVALID_PARAMS', async () => {
      await setup([routes.projects(errorReply(400, { message: 'Not a valid request.' }))]);
      const err = toolError(await t.call('search_awards', { criteria: { fiscal_years: [2024] } }));
      expect(err).toMatchObject({ code: 'INVALID_PARAMS', status: 400 });
      expect(err.message).toMatch(/HTTP 400\): Not a valid request\./);
    });

    it('HTTP 500 -> API_ERROR, not retried', async () => {
      await setup([
        routes.projects(
          errorReply(500, {
            message: 'An unexpected error occurred while processing your request. Please try again later. If the problem persists, contact support.',
          }),
        ),
      ]);
      const result = await t.call('search_awards', { criteria: { fiscal_years: [2024] } });
      expect(result.isError).toBe(true);
      const err = toolError(result);
      expect(err).toMatchObject({ code: 'API_ERROR', status: 500, retryable: false });
      expect(err.message).toContain('An unexpected error occurred');
      expect(t.requests).toHaveLength(1);
      expect(t.sleeps).toEqual([]);
    });

    it('HTTP 503 is retried with exponential back-off and then succeeds', async () => {
      await setup([routes.projects([errorReply(503, { message: 'busy' }), errorReply(503, { message: 'busy' }), fixtureReply(CORE_FIXTURE)])]);
      const sc = ok(await t.call('search_awards', { criteria: { fiscal_years: [2024] } }), searchAwardsOutput);
      expect(sc.results).toHaveLength(3);
      expect(t.requests).toHaveLength(3);
      expect(t.sleeps).toEqual([1000, 2000]);
      // retries resend the identical body
      expect(new Set(t.requests.map((r) => r.rawBody)).size).toBe(1);
    });

    it('HTTP 429 honours Retry-After and gives up after maxRetries with RATE_LIMIT', async () => {
      await setup([routes.projects({ status: 429, json: { message: 'slow down' }, headers: { 'retry-after': '5' } })]);
      const err = toolError(await t.call('search_awards', { criteria: { fiscal_years: [2024] } }));
      expect(err).toMatchObject({ code: 'RATE_LIMIT', status: 429, retryable: true });
      expect(t.requests).toHaveLength(4); // 1 + NIH_API_MAX_RETRIES (3)
      expect(t.sleeps).toEqual([5000, 5000, 5000]);
    });

    it('network failures are retried and reported as NETWORK_ERROR', async () => {
      const failure = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      await setup([routes.projects({ throws: failure })], { env: { NIH_API_MAX_RETRIES: '1' } });
      const err = toolError(await t.call('search_awards', { criteria: { fiscal_years: [2024] } }));
      expect(err.code).toBe('NETWORK_ERROR');
      expect(err.message).toContain('ECONNREFUSED');
      expect(t.requests).toHaveLength(2);
    });

    it('a 200 response without a results array -> API_ERROR (unexpected shape)', async () => {
      await setup([routes.projects({ json: { meta: { total: 0 } } })]);
      const err = toolError(await t.call('search_awards', { criteria: { fiscal_years: [2024] } }));
      expect(err.code).toBe('API_ERROR');
      expect(err.message).toMatch(/unexpected response shape/);
    });
  });
});

// ===========================================================================
// summarize_awards
// ===========================================================================

describe('summarize_awards', () => {
  const PI1 = makePI({ profile_id: 1, first: 'Jane', last: 'Smith', contact: true });
  const PI1co = makePI({ profile_id: 1, first: 'Jane', last: 'Smith', contact: false });
  const PI2 = makePI({ profile_id: 2, first: 'Raj', middle: 'K', last: 'Patel', contact: true });
  const PI3 = makePI({ profile_id: 3, first: 'Ana', last: 'Lopez', contact: true });

  const RECORDS = [
    makeProject({ core: 'R01CA000001', fy: 2024, amount: 100, ic: 'NCI', pis: [PI1] }),
    makeProject({ core: 'R01MH000002', fy: 2024, amount: 300, ic: 'NIMH', pis: [PI2, PI1co] }),
    makeProject({ core: 'R01CA000001', fy: 2023, amount: 600, ic: 'NCI', org: 'NEW MEXICO STATE UNIVERSITY', city: 'LAS CRUCES', pis: [PI1] }),
    makeProject({ core: 'R21MH000003', fy: 2023, amount: null, ic: 'NIMH', org: 'NEW MEXICO STATE UNIVERSITY', city: 'LAS CRUCES', mechanism: 'OR', fundingMechanism: undefined, pis: [PI3] }),
  ];

  it('auto-excludes subprojects, sends the aggregation request and computes totals, median and shares', async () => {
    await setup([routes.projects(pagedReply(RECORDS))]);
    const sc = ok(await t.call('summarize_awards', { criteria: { org_states: ['nm'], fiscal_years: [2023, 2024] } }), summarizeAwardsOutput);

    expect(projectBodies()).toEqual([
      {
        criteria: { org_states: ['NM'], fiscal_years: [2023, 2024], exclude_subprojects: true },
        include_fields: SUMMARIZE_FIELDS,
        offset: 0,
        limit: 500,
        sort_field: 'appl_id',
        sort_order: 'desc',
      },
    ]);
    expect(sc.request).toEqual({ org_states: ['NM'], fiscal_years: [2023, 2024], exclude_subprojects: true });
    expect(sc.meta).toMatchObject({ matching_records: 4, analyzed_records: 4, complete: true, requests_made: 1 });
    expect(sc.meta.note).toMatch(/Subprojects excluded/);

    expect(sc.totals).toEqual({
      project_records: 4,
      unique_core_projects: 3,
      unique_organizations: 2,
      unique_pis: 3,
      total_award_amount: 1000,
      mean_award_amount: 333,
      median_award_amount: 300,
      records_without_amount: 1,
    });
    expect(sc.groups.fiscal_year).toEqual([
      { key: '2023', label: null, project_count: 2, total_award_amount: 600, share_of_funding: 0.6 },
      { key: '2024', label: null, project_count: 2, total_award_amount: 400, share_of_funding: 0.4 },
    ]);
    expect(sc.groups.admin_ic).toEqual([
      { key: 'NCI', label: 'National Cancer Institute', project_count: 2, total_award_amount: 700, share_of_funding: 0.7 },
      { key: 'NIMH', label: 'National Institute of Mental Health', project_count: 2, total_award_amount: 300, share_of_funding: 0.3 },
    ]);
    expect(sum(sc.groups.admin_ic.map((g) => g.share_of_funding))).toBeCloseTo(1, 6);
  });

  it('median of an even number of amounts is the mean of the middle two; other dimensions and top_n', async () => {
    const records = [...RECORDS.slice(0, 3), makeProject({ core: 'R01CA000009', fy: 2022, amount: 1000, ic: 'NCI', pis: [PI3] })];
    await setup([routes.projects(pagedReply(records))]);
    const sc = ok(
      await t.call('summarize_awards', {
        criteria: { fiscal_years: [2022, 2023, 2024] },
        group_by: ['organization', 'contact_pi', 'funding_mechanism', 'activity_code', 'organization_type'],
        top_n: 1,
      }),
      summarizeAwardsOutput,
    );
    expect(sc.totals.median_award_amount).toBe(450); // (300 + 600) / 2
    expect(sc.totals.total_award_amount).toBe(2000);
    expect(sc.groups.organization).toEqual([
      { key: 'UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR', label: 'ALBUQUERQUE, NM', project_count: 3, total_award_amount: 1400, share_of_funding: 0.7 },
    ]);
    expect(sc.groups.contact_pi).toEqual([{ key: '3', label: 'Ana Lopez', project_count: 1, total_award_amount: 1000, share_of_funding: 0.5 }]);
    expect(sc.groups.funding_mechanism).toEqual([
      { key: 'RP', label: 'Non-SBIR/STTR', project_count: 4, total_award_amount: 2000, share_of_funding: 1 },
    ]);
    expect(sc.groups.activity_code[0]).toMatchObject({ key: 'R01', project_count: 4 });
    expect(sc.groups.organization_type[0]).toMatchObject({ key: 'SCHOOLS OF MEDICINE', project_count: 4 });
  });

  it('pages 500 at a time up to max_records, reports incomplete coverage and sends progress notifications', async () => {
    const dataset = Array.from({ length: 1300 }, (_, i) => makeProject({ core: `R01GM${String(200000 + i)}`, amount: 10 }));
    await setup([routes.projects(pagedReply(dataset))]);
    const progress = [];
    const sc = ok(
      await t.call('summarize_awards', { criteria: { fiscal_years: [2024] }, max_records: 1200 }, { onprogress: (p) => progress.push(p) }),
      summarizeAwardsOutput,
    );
    expect(projectBodies().map((b) => [b.offset, b.limit])).toEqual([
      [0, 500],
      [500, 500],
      [1000, 200],
    ]);
    expect(sc.meta).toMatchObject({ matching_records: 1300, analyzed_records: 1200, complete: false, requests_made: 3 });
    expect(sc.meta.note).toMatch(/Analyzed the 1,200 newest \(by application ID\) of 1,300 matching records/);
    expect(sc.totals.total_award_amount).toBe(12_000);
    expect(sc.totals.unique_core_projects).toBe(1200);
    expect(progress.map((p) => [p.progress, p.total])).toEqual([
      [500, 1200],
      [1000, 1200],
      [1200, 1200],
    ]);
    expect(progress[0].message).toBe('Fetched 500 records');
    const sent = t.notifications('notifications/progress');
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((n) => n.params.progressToken)).size).toBe(1);
    expect(sent[0].params.progressToken).toBeDefined();
  });

  it('stops paging when the API runs out of records', async () => {
    const dataset = Array.from({ length: 700 }, () => makeProject({ amount: 1 }));
    await setup([routes.projects(pagedReply(dataset))]);
    const progress = [];
    const sc = ok(await t.call('summarize_awards', { criteria: { fiscal_years: [2024] } }, { onprogress: (p) => progress.push(p) }), summarizeAwardsOutput);
    expect(projectBodies().map((b) => [b.offset, b.limit])).toEqual([
      [0, 500],
      [500, 500],
    ]);
    expect(sc.meta).toMatchObject({ matching_records: 700, analyzed_records: 700, complete: true, requests_made: 2 });
    expect(progress.map((p) => [p.progress, p.total])).toEqual([
      [500, 700],
      [700, 700],
    ]);
  });

  it('sends no progress notifications without a progress token', async () => {
    await setup([routes.projects(pagedReply(RECORDS))]);
    ok(await t.call('summarize_awards', { criteria: { fiscal_years: [2024] } }), summarizeAwardsOutput);
    expect(t.serverMessages.length).toBeGreaterThan(0); // the recorder works (initialize/list/call responses)
    expect(t.notifications('notifications/progress')).toEqual([]);
  });

  it('exclude_subprojects=false keeps subprojects (nothing sent, no note); sub_project_only is passed through', async () => {
    await setup([routes.projects(pagedReply(RECORDS))]);
    const a = ok(await t.call('summarize_awards', { criteria: { fiscal_years: [2024], exclude_subprojects: false } }), summarizeAwardsOutput);
    const b = ok(await t.call('summarize_awards', { criteria: { fiscal_years: [2024], sub_project_only: true } }), summarizeAwardsOutput);
    expect(projectBodies().map((x) => x.criteria)).toEqual([{ fiscal_years: [2024] }, { fiscal_years: [2024], sub_project_only: true }]);
    expect(a.meta.note).toBeUndefined();
    expect(b.meta.note).toBeUndefined();
  });

  it('subproject amounts are not double counted by default (P42ES027725 FY2024 parent only)', async () => {
    const parent = makeProject({ core: 'P42ES027725', fy: 2024, amount: 1_724_714, ic: 'NIEHS' });
    const subAmounts = [400_000, 300_000, 250_000, 200_000, 180_000, 150_000, 120_000, 74_714, 50_000];
    const subs = subAmounts.map((amount, i) => makeProject({ core: 'P42ES027725', fy: 2024, amount, ic: 'NIEHS', sub: String(6891 + i) }));
    expect(sum(subAmounts)).toBe(1_724_714);
    // The fake honours exclude_subprojects like the real API.
    await setup([routes.projects((req) => pagedReply(req.body.criteria.exclude_subprojects ? [parent] : [parent, ...subs])(req))]);
    const sc = ok(await t.call('summarize_awards', { criteria: { project_nums: ['P42ES027725'] } }), summarizeAwardsOutput);
    expect(sc.totals.total_award_amount).toBe(1_724_714);
    expect(sc.totals.project_records).toBe(1);
  });

  it('an empty result set yields zero totals and null mean/median', async () => {
    await setup([routes.projects(reporterPage([], { total: 0 }))]);
    const sc = ok(await t.call('summarize_awards', { criteria: { fiscal_years: [1990] } }), summarizeAwardsOutput);
    expect(sc.meta).toMatchObject({ matching_records: 0, analyzed_records: 0, complete: true, requests_made: 1 });
    expect(sc.totals).toMatchObject({ project_records: 0, total_award_amount: 0, mean_award_amount: null, median_award_amount: null });
    expect(sc.groups).toEqual({ fiscal_year: [], admin_ic: [] });
  });

  it.each([
    ['unknown group_by dimension', { criteria: { fiscal_years: [2024] }, group_by: ['project_title'] }],
    ['max_records above 10,000', { criteria: { fiscal_years: [2024] }, max_records: 10_001 }],
    ['empty criteria', { criteria: {} }],
    ['unknown key', { criteria: { fiscal_years: [2024] }, groupBy: ['fiscal_year'] }],
  ])('rejects %s without calling the API', async (_label, args) => {
    await setup([routes.projects(reporterPage([]))]);
    inputError(await t.call('summarize_awards', args));
    expect(t.requests).toHaveLength(0);
  });

  it('a failure on a later page returns the API error', async () => {
    const dataset = Array.from({ length: 900 }, () => makeProject());
    await setup([routes.projects((req) => (req.body.offset === 0 ? pagedReply(dataset)(req) : errorReply(500, { message: 'boom' })))]);
    const err = toolError(await t.call('summarize_awards', { criteria: { fiscal_years: [2024] } }));
    expect(err).toMatchObject({ code: 'API_ERROR', status: 500 });
    expect(t.requests).toHaveLength(2);
  });
});

// ===========================================================================
// get_project
// ===========================================================================

describe('get_project', () => {
  const byNums = (num) => (req) => req.body.criteria.project_nums?.[0] === num;

  it('by core project number: one request, most recent FY as the project, history from the same response', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE), byNums('R33MH125126'))]);
    const sc = ok(await t.call('get_project', { project_number: 'R33MH125126' }), getProjectOutput);
    expect(projectBodies()).toEqual([
      { criteria: { project_nums: ['R33MH125126'], exclude_subprojects: true }, offset: 0, limit: 100, sort_field: 'fiscal_year', sort_order: 'desc' },
    ]);
    expect(sc.project).toMatchObject({ appl_id: 11010854, fiscal_year: 2025, core_project_num: 'R33MH125126', award_amount: 549610 });
    expect(typeof sc.project.abstract).toBe('string');
    expect(sc.project.organization_detail).toMatchObject({ state: 'NM' });
    expect(sc.fiscal_year_history).toEqual([
      expect.objectContaining({ fiscal_year: 2025, project_num: '5R33MH125126-05', appl_id: 11010854, award_amount: 549610 }),
      expect.objectContaining({ fiscal_year: 2024, project_num: '5R33MH125126-04', appl_id: 10771306, award_amount: 688629 }),
      expect.objectContaining({ fiscal_year: 2023, project_num: '4R33MH125126-03', appl_id: 10718292, award_amount: 738068 }),
    ]);
    expect(sc.fiscal_year_history[0].budget_start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sc.notes.join(' ')).toMatch(/matched 3 fiscal-year records; showing the most recent \(FY 2025\)/);
    expect(sc).not.toHaveProperty('subprojects');
    expect(sc).not.toHaveProperty('publications');
  });

  it('a lower-case core number is still treated as the core (no history request)', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    ok(await t.call('get_project', { project_number: 'r33mh125126' }), getProjectOutput);
    expect(projectBodies()).toHaveLength(1);
  });

  it('by full project number: primary record plus a history request on the core, filtered to the same core/subproject', async () => {
    const all = fixture(CORE_FIXTURE).results;
    const fy2024 = all.find((r) => r.fiscal_year === 2024);
    const stray = makeProject({ core: 'R33MH125127', fy: 2022 }); // e.g. wildcard spill-over
    const subRow = makeProject({ core: 'R33MH125126', fy: 2022, sub: '0001' });
    await setup([
      routes.projects(reporterPage([fy2024]), byNums('5R33MH125126-04')),
      routes.projects(reporterPage([...all, stray, subRow]), byNums('R33MH125126')),
    ]);
    const sc = ok(await t.call('get_project', { project_number: '5R33MH125126-04' }), getProjectOutput);
    expect(projectBodies()).toEqual([
      { criteria: { project_nums: ['5R33MH125126-04'], exclude_subprojects: true }, offset: 0, limit: 100, sort_field: 'fiscal_year', sort_order: 'desc' },
      {
        criteria: { project_nums: ['R33MH125126'], exclude_subprojects: true },
        include_fields: HISTORY_FIELDS,
        offset: 0,
        limit: 500,
        sort_field: 'fiscal_year',
        sort_order: 'desc',
      },
    ]);
    expect(sc.project).toMatchObject({ fiscal_year: 2024, appl_id: 10771306, project_num: '5R33MH125126-04' });
    expect(sc.fiscal_year_history.map((h) => h.fiscal_year)).toEqual([2025, 2024, 2023]);
    expect(sc.notes).toEqual([]);
  });

  it('by appl_id: appl_ids criteria (subprojects not excluded) plus a history request', async () => {
    const all = fixture(CORE_FIXTURE).results;
    await setup([
      routes.projects(reporterPage([all[2]]), (req) => Boolean(req.body.criteria.appl_ids)),
      routes.projects(reporterPage(all), byNums('R33MH125126')),
    ]);
    const sc = ok(await t.call('get_project', { appl_id: 10718292 }), getProjectOutput);
    expect(projectBodies()[0].criteria).toEqual({ appl_ids: [10718292] });
    expect(projectBodies()).toHaveLength(2);
    expect(sc.project).toMatchObject({ appl_id: 10718292, fiscal_year: 2023 });
    expect(sc.fiscal_year_history).toHaveLength(3);
  });

  it('a number that only identifies a subproject falls back to an unfiltered search and builds the subproject history', async () => {
    const sub = fixture('projects-subprojects').results[0]; // 5U54MD007586-38, subproject 9673
    const older = { ...sub, appl_id: 10500001, fiscal_year: 2023, project_num: '5U54MD007586-37' };
    const sibling = { ...sub, appl_id: 10890190, subproject_id: '9674' };
    await setup([
      routes.projects(reporterPage([]), (req) => req.body.criteria.exclude_subprojects === true && byNums('5U54MD007586-38')(req)),
      routes.projects(reporterPage([sub]), byNums('5U54MD007586-38')),
      routes.projects(reporterPage([sub, sibling, older]), byNums('U54MD007586')),
    ]);
    const sc = ok(await t.call('get_project', { project_number: '5U54MD007586-38', include_subprojects: true }), getProjectOutput);
    expect(projectBodies().map((b) => b.criteria)).toEqual([
      { project_nums: ['5U54MD007586-38'], exclude_subprojects: true },
      { project_nums: ['5U54MD007586-38'] },
      { project_nums: ['U54MD007586'], sub_project_only: true },
    ]);
    expect(sc.project).toMatchObject({ subproject_id: '9673', fiscal_year: 2024 });
    expect(sc.fiscal_year_history.map((h) => [h.fiscal_year, h.appl_id])).toEqual([
      [2024, 10890189],
      [2023, 10500001],
    ]);
    expect(sc.notes.join(' ')).toMatch(/itself a subproject; include_subprojects was ignored/);
    expect(sc).not.toHaveProperty('subprojects');
  });

  it('subproject fiscal-year history pages through every subproject row of the core (>500 rows)', async () => {
    // A center with 60 subprojects per year, FY2015-2024 (600 rows): subproject
    // "0007" has 10 fiscal-year records spread over two 500-row pages.
    const rows = [];
    for (let fy = 2024; fy >= 2015; fy -= 1) {
      for (let s = 1; s <= 60; s += 1) rows.push(makeProject({ core: 'U54MD007586', fy, sub: String(s).padStart(4, '0') }));
    }
    rows.sort((a, b) => b.appl_id - a.appl_id);
    const target = rows.find((r) => r.fiscal_year === 2024 && r.subproject_id === '0007');
    await setup([
      routes.projects(reporterPage([target]), (req) => Boolean(req.body.criteria.appl_ids)),
      routes.projects(pagedReply(rows), byNums('U54MD007586')),
    ]);
    const sc = ok(await t.call('get_project', { appl_id: target.appl_id }), getProjectOutput);
    const history = projectBodies().filter((b) => b.criteria.sub_project_only);
    expect(history.map((b) => [b.offset, b.limit, b.sort_field, b.sort_order])).toEqual([
      [0, 500, 'appl_id', 'desc'],
      [500, 500, 'appl_id', 'desc'],
    ]);
    expect(history[0].criteria).toEqual({ project_nums: ['U54MD007586'], sub_project_only: true });
    expect(history[0].include_fields).toEqual(HISTORY_FIELDS);
    expect(sc.fiscal_year_history.map((h) => h.fiscal_year)).toEqual([2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015]);
    expect((sc.notes ?? []).join(' ')).not.toMatch(/Subproject history covers/);
  });

  it('notes when a subproject history scan stops before covering every row', async () => {
    const target = makeProject({ core: 'U54MD007586', fy: 2024, sub: '0007' });
    // The API claims 9,000 subproject rows; the scan stops at 5,000.
    const rows = Array.from({ length: 5000 }, (_, i) => makeProject({ core: 'U54MD007586', fy: 2024 - (i % 20), sub: String(i % 250).padStart(4, '0') }));
    await setup([
      routes.projects(reporterPage([target]), (req) => Boolean(req.body.criteria.appl_ids)),
      routes.projects(pagedReply(rows, { total: 9000 }), byNums('U54MD007586')),
    ]);
    const sc = ok(await t.call('get_project', { appl_id: target.appl_id }), getProjectOutput);
    expect(projectBodies().filter((b) => b.criteria.sub_project_only)).toHaveLength(10);
    expect(sc.notes.join(' ')).toMatch(/Subproject history covers the 5000 newest \(by application ID\) of 9000 subproject records of U54MD007586/);
  });

  it('a parent award with more than 500 history records notes the truncation', async () => {
    const primary = makeProject({ core: 'P30CA016086', fy: 2024 });
    const rows = Array.from({ length: 500 }, (_, i) => makeProject({ core: 'P30CA016086', fy: 2024 - Math.floor(i / 12) }));
    await setup([
      routes.projects(reporterPage([primary]), byNums('5P30CA016086-50')),
      routes.projects(reporterPage(rows, { total: 620, limit: 500 }), byNums('P30CA016086')),
    ]);
    const sc = ok(await t.call('get_project', { project_number: '5P30CA016086-50' }), getProjectOutput);
    expect(sc.notes.join(' ')).toMatch(/Fiscal-year history truncated to the 500 most recent records/);
  });

  it('by core number with more records than the first page: fetches the full history and reports the true match count', async () => {
    // 168 non-subproject rows (4 per year, FY1985-2026); the primary page holds only 100.
    const rows = [];
    for (let fy = 2026; fy >= 1985; fy -= 1) for (let k = 0; k < 4; k += 1) rows.push(makeProject({ core: 'P30CA016086', fy }));
    await setup([routes.projects(pagedReply(rows), byNums('P30CA016086'))]);
    const sc = ok(await t.call('get_project', { project_number: 'P30CA016086' }), getProjectOutput);
    const bodies = projectBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ criteria: { project_nums: ['P30CA016086'], exclude_subprojects: true }, include_fields: HISTORY_FIELDS, limit: 500 });
    expect(sc.fiscal_year_history).toHaveLength(168);
    expect(sc.fiscal_year_history.at(-1).fiscal_year).toBe(1985);
    expect(sc.notes.join(' ')).toMatch(/matched 168 fiscal-year records/);
  });

  it('include_publications surfaces a PubMed outage as publications.note and still returns the links', async () => {
    await setup([
      routes.projects(reporterPage([makeProject({ core: 'R01GM123456', fy: 2019, appl_id: 9988475 })])),
      routes.publications(fixtureReply('publications-R01GM123456')),
      routes.esummary(errorReply(500, { error: 'backend down' })),
    ]);
    const sc = ok(await t.call('get_project', { project_number: 'R01GM123456', include_publications: true, publication_limit: 5 }), getProjectOutput);
    expect(sc.publications.note).toMatch(/PubMed metadata unavailable/);
    expect(sc.publications.items).toHaveLength(5);
    expect(sc.publications.items[0]).toMatchObject({ pmid: 22642909 });
  });

  it('include_subprojects lists the same-FY subprojects of a parent award (amounts sum to the parent)', async () => {
    const parent = makeProject({ core: 'P42ES027725', fy: 2024, amount: 1_724_714, ic: 'NIEHS' });
    const subAmounts = [400_000, 300_000, 250_000, 200_000, 180_000, 150_000, 120_000, 74_714, 50_000];
    const subs = subAmounts.map((amount, i) => makeProject({ core: 'P42ES027725', fy: 2024, amount, ic: 'NIEHS', sub: String(6891 + i) }));
    await setup([
      routes.projects(reporterPage(subs), (req) => req.body.criteria.sub_project_only === true),
      routes.projects(reporterPage([parent]), byNums('P42ES027725')),
    ]);
    const sc = ok(await t.call('get_project', { project_number: 'P42ES027725', include_subprojects: true }), getProjectOutput);
    expect(projectBodies()).toEqual([
      { criteria: { project_nums: ['P42ES027725'], exclude_subprojects: true }, offset: 0, limit: 100, sort_field: 'fiscal_year', sort_order: 'desc' },
      {
        criteria: { project_nums: ['P42ES027725'], fiscal_years: [2024], sub_project_only: true },
        include_fields: [...SUMMARY_INCLUDE_FIELDS],
        offset: 0,
        limit: 500,
        sort_field: 'subproject_id',
        sort_order: 'asc',
      },
    ]);
    expect(sc.subprojects.count).toBe(9);
    expect(sc.subprojects.items.map((s) => s.subproject_id)).toEqual(subs.map((s) => s.subproject_id));
    expect(sum(sc.subprojects.items.map((s) => s.award_amount))).toBe(sc.project.award_amount);
  });

  it('include_publications chains RePORTER publications -> PubMed ESummary', async () => {
    const project = makeProject({ core: 'R01GM123456', fy: 2019, appl_id: 9988475 });
    await setup([
      routes.projects(reporterPage([project])),
      routes.publications(fixtureReply('publications-R01GM123456')),
      routes.esummary(fixtureReply('esummary')),
    ]);
    const sc = ok(await t.call('get_project', { project_number: 'R01GM123456', include_publications: true, publication_limit: 5 }), getProjectOutput);
    expect(publicationBodies()).toEqual([
      { criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 5, sort_field: 'pmid', sort_order: 'desc' },
      // The page is full and more rows follow: the last PMID's remaining link rows are fetched.
      { criteria: { core_project_nums: ['R01GM123456'], pmids: [31527666] }, offset: 0, limit: 500, sort_field: 'pmid', sort_order: 'desc' },
    ]);
    const pubmed = t.fake.byPath(ESUMMARY_PATH);
    expect(pubmed).toHaveLength(1);
    expect(pubmed[0].contentType).toBe('application/x-www-form-urlencoded');
    expect(pubmed[0].body).toEqual({ db: 'pubmed', retmode: 'json', tool: 'nih-reporter-mcp', id: '22642909,30024376,32995509,39793560,31527666' });
    expect(sc.publications).toMatchObject({ total: 17, returned: 5 });
    expect(sc.publications.items[0]).toMatchObject({ pmid: 22642909, core_project_nums: ['R01GM123456'], appl_ids: [9988475] });
    expect(sc.publications.items[0].title).toMatch(/^Virus-like particle-induced protection against MRSA/);
    expect(sc.notes.join(' ')).toMatch(/Showing 5 of 17 publication links/);
  });

  it('not found -> NOT_FOUND after the subproject fallback', async () => {
    await setup([routes.projects(reporterPage([], { total: 0 }))]);
    const result = await t.call('get_project', { project_number: 'R01XX999999' });
    expect(result.isError).toBe(true);
    const err = toolError(result);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toContain('R01XX999999');
    expect(err.details).toEqual({ project_number: 'R01XX999999' });
    expect(projectBodies()).toHaveLength(2);
  });

  it('appl_id not found -> NOT_FOUND after one request', async () => {
    await setup([routes.projects(reporterPage([], { total: 0 }))]);
    const err = toolError(await t.call('get_project', { appl_id: 1 }));
    expect(err).toMatchObject({ code: 'NOT_FOUND', details: { appl_id: 1 } });
    expect(projectBodies()).toHaveLength(1);
  });

  it.each([
    ['neither identifier', {}, /exactly one of project_number or appl_id/],
    ['both identifiers', { project_number: 'R01GM123456', appl_id: 1 }, /exactly one of project_number or appl_id/],
    ['wildcard', { project_number: 'R01GM12*' }, /Wildcards are not allowed/],
    ['unknown key', { project_num: 'R01GM123456' }, /Unrecognized key/],
    ['publication_limit too high', { project_number: 'R01GM123456', publication_limit: 501 }, /publication_limit/],
  ])('rejects %s without calling the API', async (_label, args, pattern) => {
    await setup([routes.projects(reporterPage([]))]);
    inputError(await t.call('get_project', args), pattern);
    expect(t.requests).toHaveLength(0);
  });
});

// ===========================================================================
// search_pis
// ===========================================================================

describe('search_pis', () => {
  it('rejects names with no usable part before any request', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    for (const pi_name of [',', ' , ', ',,', '.']) {
      inputError(await t.call('search_pis', { pi_name }));
    }
    expect(t.requests).toHaveLength(0);
  });

  it('"Last, First" keeps only PIs matching both parts (co-PIs with only one part matching are dropped)', async () => {
    const jane = makePI({ profile_id: 11, first: 'Jane', last: 'Smith', contact: true });
    const smithers = makePI({ profile_id: 12, first: 'John', last: 'Smithers' });
    const doe = makePI({ profile_id: 13, first: 'Jane', last: 'Doe' });
    const jones = makePI({ profile_id: 99, first: 'Bob', last: 'Jones' });
    const records = [
      makeProject({ core: 'R01GM000001', fy: 2024, amount: 100, pis: [jane, smithers] }),
      makeProject({ core: 'R01GM000002', fy: 2024, amount: 200, pis: [jane, doe, jones] }),
    ];
    await setup([routes.projects(pagedReply(records))]);
    const sc = ok(await t.call('search_pis', { pi_name: 'Smith, Jane' }), searchPIsOutput);
    expect(projectBodies()[0].criteria).toEqual({ pi_names: [{ last_name: 'Smith', first_name: 'Jane' }] });
    expect(sc.investigators.map((i) => i.profile_id)).toEqual([11]);
  });

  it('builds name/state/year criteria, groups by profile and sums the award amounts', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    const sc = ok(
      await t.call('search_pis', { pi_name: 'Abbott, Christopher', org_states: ['nm'], fiscal_years: [2023, 2024, 2025] }),
      searchPIsOutput,
    );
    expect(projectBodies()).toEqual([
      {
        criteria: { pi_names: [{ last_name: 'Abbott', first_name: 'Christopher' }], org_states: ['NM'], fiscal_years: [2023, 2024, 2025] },
        include_fields: [...SUMMARY_INCLUDE_FIELDS],
        offset: 0,
        limit: 500,
        sort_field: 'appl_id',
        sort_order: 'desc',
      },
    ]);
    expect(sc.meta).toEqual({ matching_project_records: 3, scanned_project_records: 3, complete: true, investigators: 1 });
    expect(sc.investigators).toHaveLength(1);
    expect(sc.investigators[0]).toMatchObject({
      profile_id: 10603393,
      name: 'Christopher C Abbott',
      fiscal_years: [2023, 2024, 2025],
      project_count: 3,
      core_projects: ['R33MH125126'],
      contact_pi_on: 3,
      total_award_amount: 549610 + 688629 + 738068,
    });
    expect(sc.investigators[0].organizations).toHaveLength(1);
    expect(sc.investigators[0]).not.toHaveProperty('projects');
  });

  it('pages across requests up to max_records, filters co-PIs that do not match and groups by profile_id', async () => {
    const smith = (name) => makePI({ profile_id: 11, first: name.split(' ')[0], last: name.split(' ').slice(-1)[0], full_name: name, contact: true, title: 'PROFESSOR' });
    const smithers = makePI({ profile_id: 12, first: 'John', last: 'Smithers', contact: true });
    const jones = makePI({ profile_id: 99, first: 'Bob', last: 'Jones' });
    const dataset = Array.from({ length: 1500 }, (_, i) => {
      if (i % 3 === 2) return makeProject({ core: `R01GM${300000 + i}`, amount: 5, pis: [smithers, jones], org: 'ORG B' });
      // same profile, two spellings across records
      return makeProject({ core: `R01GM${300000 + i}`, amount: 10, pis: [smith(i % 2 ? 'JANE A SMITH' : 'Jane Smith'), jones], org: i % 2 ? 'ORG A' : 'ORG C' });
    });
    await setup([routes.projects(pagedReply(dataset))]);
    const sc = ok(await t.call('search_pis', { pi_name: 'smith', max_records: 1200 }), searchPIsOutput);

    expect(projectBodies().map((b) => [b.offset, b.limit])).toEqual([
      [0, 500],
      [500, 500],
      [1000, 200],
    ]);
    expect(projectBodies()[0].criteria).toEqual({ pi_names: [{ any_name: 'smith' }] });
    expect(sc.meta).toMatchObject({ matching_project_records: 1500, scanned_project_records: 1200, complete: false, investigators: 2 });
    expect(sc.meta.note).toMatch(/Scanned the 1200 newest \(by application ID\) of 1500/);

    const scanned = dataset.slice(0, 1200);
    const smithCount = scanned.filter((r) => r.principal_investigators[0].profile_id === 11).length;
    const byId = Object.fromEntries(sc.investigators.map((i) => [i.profile_id, i]));
    expect(Object.keys(byId).sort()).toEqual(['11', '12']); // Bob Jones (co-PI) is not a match
    expect(byId[11]).toMatchObject({ project_count: smithCount, contact_pi_on: smithCount, total_award_amount: smithCount * 10, titles: ['PROFESSOR'] });
    expect(byId[11].organizations.sort()).toEqual(['ORG A', 'ORG C']);
    expect(byId[11].name).toBe('Jane Smith'); // first record seen; later spellings merge into the same profile
    expect(byId[12]).toMatchObject({ name: 'John Smithers', project_count: 1200 - smithCount, total_award_amount: (1200 - smithCount) * 5 });
    // sorted by project_count desc
    expect(sc.investigators[0].profile_id).toBe(11);
  });

  it('stops paging when the API reports no more records', async () => {
    const dataset = Array.from({ length: 600 }, () => makeProject());
    await setup([routes.projects(pagedReply(dataset))]);
    const sc = ok(await t.call('search_pis', { pi_profile_id: 1, max_records: 2000 }), searchPIsOutput);
    expect(projectBodies().map((b) => [b.offset, b.limit])).toEqual([
      [0, 500],
      [500, 500],
    ]);
    expect(projectBodies()[0].criteria).toEqual({ pi_profile_ids: [1] });
    expect(sc.meta).toMatchObject({ scanned_project_records: 600, complete: true });
    expect(sc.meta).not.toHaveProperty('note');
  });

  it('does not double count a subproject when the PI also holds the parent award', async () => {
    const lead = makePI({ profile_id: 5, first: 'Pat', last: 'Lead', contact: true });
    const other = makePI({ profile_id: 6, first: 'Sam', last: 'Other', contact: true });
    const parent = makeProject({ core: 'P42ES027725', fy: 2024, amount: 1_724_714, pis: [lead] });
    const subLead = makeProject({ core: 'P42ES027725', fy: 2024, amount: 200_000, sub: '6891', pis: [lead] });
    const subOther = makeProject({ core: 'P42ES027725', fy: 2024, amount: 300_000, sub: '6892', pis: [other] });
    // API order puts subprojects first: the tool must still not double count.
    await setup([routes.projects(reporterPage([subLead, subOther, parent]))]);
    const sc = ok(await t.call('search_pis', { pi_profile_id: 5, include_projects: true }), searchPIsOutput);
    expect(sc.investigators).toHaveLength(1);
    expect(sc.investigators[0]).toMatchObject({ profile_id: 5, project_count: 2, total_award_amount: 1_724_714, core_projects: ['P42ES027725'] });
    // the latest-per-core project shown is the parent, not the subproject
    expect(sc.investigators[0].projects).toHaveLength(1);
    expect(sc.investigators[0].projects[0]).toMatchObject({ subproject_id: null, award_amount: 1_724_714 });

    expect(t.fake.unmatched).toEqual([]);
    await t.close();
    await setup([routes.projects(reporterPage([subLead, subOther, parent]))]);
    const sc2 = ok(await t.call('search_pis', { pi_profile_id: 6 }), searchPIsOutput);
    expect(sc2.investigators[0]).toMatchObject({ profile_id: 6, total_award_amount: 300_000, project_count: 1 });
  });

  it('include_projects returns the latest fiscal year per core project', async () => {
    await setup([routes.projects(fixtureReply(CORE_FIXTURE))]);
    const sc = ok(await t.call('search_pis', { pi_profile_id: 10603393, include_projects: true }), searchPIsOutput);
    expect(sc.investigators[0].projects).toHaveLength(1);
    expect(sc.investigators[0].projects[0]).toMatchObject({ fiscal_year: 2025, appl_id: 11010854 });
  });

  it('no matches -> empty investigator list', async () => {
    await setup([routes.projects(reporterPage([], { total: 0 }))]);
    const sc = ok(await t.call('search_pis', { pi_name: 'Nobody Here', organization: 'NOWHERE U' }), searchPIsOutput);
    expect(projectBodies()[0].criteria).toEqual({ pi_names: [{ any_name: 'Nobody Here' }], org_names: ['NOWHERE U'] });
    expect(sc).toMatchObject({ investigators: [], meta: { matching_project_records: 0, complete: true, investigators: 0 } });
  });

  it.each([
    ['no name or profile id', { organization: 'UNM' }, /pi_name or pi_profile_id/],
    ['bad state', { pi_name: 'Smith', org_states: ['NMX'] }, /org_states/],
    ['max_records above 2000', { pi_name: 'Smith', max_records: 2001 }, /max_records/],
    ['unknown key', { pi_name: 'Smith', name: 'x' }, /Unrecognized key/],
  ])('rejects %s without calling the API', async (_label, args, pattern) => {
    await setup([routes.projects(reporterPage([]))]);
    inputError(await t.call('search_pis', args), pattern);
    expect(t.requests).toHaveLength(0);
  });
});

// ===========================================================================
// get_publications
// ===========================================================================

describe('get_publications', () => {
  const PMIDS = ['22642909', '30024376', '32995509', '39793560', '31527666'];

  it('converts full project numbers to core numbers, de-duplicates, sorts by pmid and enriches from PubMed', async () => {
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary(fixtureReply('esummary'))]);
    const sc = ok(
      await t.call('get_publications', { criteria: { project_nums: ['5R01GM123456-06', 'R01GM123456-05A1S1'], core_project_nums: ['r01gm123456'] } }),
      getPublicationsOutput,
    );
    expect(publicationBodies()).toEqual([{ criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 25, sort_field: 'pmid', sort_order: 'desc' }]);
    expect(t.fake.byPath(PROJECTS_PATH)).toHaveLength(0);
    expect(t.fake.byPath(ESUMMARY_PATH).map((r) => r.body)).toEqual([{ db: 'pubmed', retmode: 'json', tool: 'nih-reporter-mcp', id: PMIDS.join(',') }]);
    expect(t.fake.byPath(ICITE_PATH)).toHaveLength(0);

    expect(sc.request).toEqual({ core_project_nums: ['R01GM123456'] });
    expect(sc.meta).toMatchObject({ total: 17, offset: 0, limit: 25, returned: 5, has_more: true, next_offset: 5, unique_pmids_in_page: 5, enriched: true });
    expect(sc.meta).not.toHaveProperty('enrichment_error');
    expect(sc.publications.map((p) => String(p.pmid))).toEqual(PMIDS);
    const first = sc.publications[0];
    expect(first).toMatchObject({
      pmid: 22642909,
      core_project_nums: ['R01GM123456'],
      appl_ids: [9988475],
      pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/22642909/',
      title: expect.stringMatching(/^Virus-like particle-induced protection against MRSA/),
    });
    expect(first.authors.length).toBeGreaterThan(0);
    expect(typeof first.pub_year).toBe('number');
  });

  it('resolves appl_ids to core project numbers with a projects request first', async () => {
    await setup([
      routes.projects(reporterPage([{ appl_id: 9988475, core_project_num: 'R01GM123456' }])),
      routes.publications(fixtureReply('publications-R01GM123456')),
      routes.esummary(fixtureReply('esummary')),
    ]);
    const sc = ok(await t.call('get_publications', { criteria: { appl_ids: [9988475] }, sort_order: 'asc' }), getPublicationsOutput);
    expect(projectBodies()).toEqual([{ criteria: { appl_ids: [9988475] }, include_fields: ['ApplId', 'CoreProjectNum'], offset: 0, limit: 1 }]);
    expect(publicationBodies()).toEqual([{ criteria: { core_project_nums: ['R01GM123456'] }, offset: 0, limit: 25, sort_field: 'pmid', sort_order: 'asc' }]);
    // never pass appl_ids to the publications endpoint (it is not a row filter)
    expect(publicationBodies()[0].criteria).not.toHaveProperty('appl_ids');
    expect(t.requests.map((r) => r.path)).toEqual([PROJECTS_PATH, PUBLICATIONS_PATH, ESUMMARY_PATH]);
    expect(sc.publications).toHaveLength(5);
  });

  it('core_project_nums, project_nums and resolved appl_ids are merged into ONE core_project_nums list (OR), pmids stay a separate AND filter', async () => {
    // NOTE: the criteria description says "Different filter types are combined
    // with AND"; for the three project identifiers the tool actually ORs them.
    await setup([
      routes.projects(reporterPage([{ appl_id: 9988475, core_project_num: 'R01GM123456' }])),
      routes.publications(reporterPage([])),
    ]);
    ok(
      await t.call('get_publications', {
        criteria: { core_project_nums: ['R01AA000001'], project_nums: ['1R21AA000002-01'], appl_ids: [9988475], pmids: [5] },
        enrich: false,
      }),
      getPublicationsOutput,
    );
    expect(publicationBodies()[0].criteria).toEqual({ core_project_nums: ['R01AA000001', 'R21AA000002', 'R01GM123456'], pmids: [5] });
  });

  it('appl_ids that match nothing -> NOT_FOUND without a publications request', async () => {
    await setup([routes.projects(reporterPage([], { total: 0 }))]);
    const err = toolError(await t.call('get_publications', { criteria: { appl_ids: [1, 2] } }));
    expect(err).toMatchObject({ code: 'NOT_FOUND', details: { appl_ids: [1, 2] } });
    expect(publicationBodies()).toHaveLength(0);
  });

  it('de-duplicates PMIDs (numbers and numeric strings); enrich=false skips PubMed', async () => {
    await setup([routes.publications(reporterPage([{ coreproject: 'R01GM123456', pmid: 32995509, applid: 9988475 }]))]);
    const sc = ok(
      await t.call('get_publications', { criteria: { pmids: [32995509, '32995509', 22642909] }, enrich: false, pagination: { offset: 0, limit: 10 } }),
      getPublicationsOutput,
    );
    expect(publicationBodies()).toEqual([{ criteria: { pmids: [32995509, 22642909] }, offset: 0, limit: 10, sort_field: 'pmid', sort_order: 'desc' }]);
    expect(t.fake.byPath(ESUMMARY_PATH)).toHaveLength(0);
    expect(sc.meta.enriched).toBe(false);
    expect(sc.publications).toEqual([
      { pmid: 32995509, core_project_nums: ['R01GM123456'], appl_ids: [9988475], pubmed_url: 'https://pubmed.ncbi.nlm.nih.gov/32995509/' },
    ]);
  });

  it('merges link rows of one PMID funded by several projects', async () => {
    const rows = [
      { coreproject: 'U54AI065357', pmid: 17664324, applid: 111 },
      { coreproject: 'R01GM123456', pmid: 17664324, applid: 222 },
      { coreproject: 'R01GM123456', pmid: 17664300, applid: 222 },
    ];
    await setup([routes.publications(reporterPage(rows, { total: 3 }))]);
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['U54AI065357', 'R01GM123456'] }, enrich: false }), getPublicationsOutput);
    expect(sc.meta).toMatchObject({ returned: 3, unique_pmids_in_page: 2 });
    expect(sc.publications[0]).toMatchObject({ pmid: 17664324, core_project_nums: ['U54AI065357', 'R01GM123456'], appl_ids: [111, 222] });
  });

  it('include_citation_metrics calls iCite and ignores rows for PMIDs that were not requested', async () => {
    const icite = {
      data: [
        { pmid: 22642909, citation_count: 40, relative_citation_ratio: 1.5, nih_percentile: 70.2, expected_citations_per_year: 2.1, is_research_article: 'Yes', is_clinical: 'No' },
        { pmid: 30024376, citation_count: 3, relative_citation_ratio: null, nih_percentile: null, expected_citations_per_year: null, is_research_article: true, is_clinical: false },
        // iCite's default result set leaks in for bad input: must be ignored
        { pmid: 1, citation_count: 999 },
      ],
    };
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary(fixtureReply('esummary')), routes.icite({ json: icite })]);
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] }, include_citation_metrics: true }), getPublicationsOutput);
    const req = t.fake.byPath(ICITE_PATH);
    expect(req).toHaveLength(1);
    expect(req[0].method).toBe('GET');
    expect(req[0].query.pmids).toBe(PMIDS.join(','));
    expect(req[0].query.fl).toContain('relative_citation_ratio');
    const byPmid = Object.fromEntries(sc.publications.map((p) => [p.pmid, p]));
    expect(byPmid[22642909].citation_metrics).toEqual({
      citation_count: 40,
      relative_citation_ratio: 1.5,
      nih_percentile: 70.2,
      expected_citations_per_year: 2.1,
      is_research_article: true,
      is_clinical: false,
    });
    expect(byPmid[30024376].citation_metrics).toMatchObject({ citation_count: 3, is_research_article: true, is_clinical: false });
    expect(byPmid[32995509].citation_metrics).toBeNull();
    expect(Object.keys(byPmid)).not.toContain('1');
  });

  it('PubMed failure (HTTP 500) still returns the publications with an enrichment_error', async () => {
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary(errorReply(500, { error: 'backend down' }))]);
    const result = await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } });
    const sc = ok(result, getPublicationsOutput);
    expect(sc.publications).toHaveLength(5);
    expect(sc.meta.enriched).toBe(false);
    expect(sc.meta.enrichment_error).toMatch(/^PubMed metadata unavailable: .*HTTP 500/);
    expect(sc.publications[0]).not.toHaveProperty('title');
  });

  it('PubMed errors reported with HTTP 200 (top-level error) are surfaced as enrichment_error', async () => {
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary({ json: { error: 'Too many UIDs in request' } })]);
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } }), getPublicationsOutput);
    expect(sc.meta.enriched).toBe(false);
    expect(sc.meta.enrichment_error).toContain('Too many UIDs in request');
  });

  it('PubMed 503 is retried (maxRetries 2) before giving up', async () => {
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary(errorReply(503, {}))]);
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } }), getPublicationsOutput);
    expect(t.fake.byPath(ESUMMARY_PATH)).toHaveLength(3);
    expect(sc.meta.enrichment_error).toMatch(/PubMed/);
  });

  it('a per-uid ESummary error leaves that publication with title null', async () => {
    const esummary = fixture('esummary');
    esummary.result['30024376'] = { uid: '30024376', error: 'cannot get document summary' };
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary({ json: esummary })]);
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } }), getPublicationsOutput);
    const byPmid = Object.fromEntries(sc.publications.map((p) => [p.pmid, p]));
    expect(byPmid[30024376].title).toBeNull();
    expect(byPmid[22642909].title).toEqual(expect.any(String));
    expect(sc.meta.enriched).toBe(true);
  });

  it('iCite failure still returns the publications with an enrichment_error', async () => {
    await setup([
      routes.publications(fixtureReply('publications-R01GM123456')),
      routes.esummary(fixtureReply('esummary')),
      routes.icite(errorReply(400, { error: 'bad' })),
    ]);
    const sc = ok(
      await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] }, include_citation_metrics: true }),
      getPublicationsOutput,
    );
    expect(sc.meta.enriched).toBe(true);
    expect(sc.meta.enrichment_error).toMatch(/iCite citation metrics unavailable/);
  });

  it('sends the NCBI api_key when configured; NCBI_ENRICHMENT_ENABLED=false disables PubMed entirely', async () => {
    await setup([routes.publications(fixtureReply('publications-R01GM123456')), routes.esummary(fixtureReply('esummary'))], {
      env: { NCBI_API_KEY: 'secret-key', NCBI_EMAIL: 'ops@example.org' },
    });
    ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } }), getPublicationsOutput);
    expect(t.fake.byPath(ESUMMARY_PATH)[0].body).toMatchObject({ api_key: 'secret-key', email: 'ops@example.org' });
    expect(t.fake.unmatched).toEqual([]);
    await t.close();

    await setup([routes.publications(fixtureReply('publications-R01GM123456'))], { env: { NCBI_ENRICHMENT_ENABLED: 'false' } });
    const sc = ok(await t.call('get_publications', { criteria: { core_project_nums: ['R01GM123456'] } }), getPublicationsOutput);
    expect(t.fake.byPath(ESUMMARY_PATH)).toHaveLength(0);
    expect(sc.meta.enriched).toBe(false);
  });

  it.each([['PMC123'], ['10.1093/x'], [-5], [1.5]])('a bad PMID (%j) gets the specific error message', async (pmid) => {
    await setup([routes.publications(reporterPage([]))]);
    inputError(await t.call('get_publications', { criteria: { pmids: [pmid] } }), /PMIDs must be positive integers \(e\.g\. 32995509\), not PMCIDs or DOIs/);
    expect(t.requests).toHaveLength(0);
  });

  it('full project numbers given as core_project_nums are converted to the core', async () => {
    await setup([routes.publications(reporterPage([]))]);
    ok(await t.call('get_publications', { criteria: { core_project_nums: ['5r01gm123456-06', 'R01GM1234*'] }, enrich: false }), getPublicationsOutput);
    expect(publicationBodies()[0].criteria.core_project_nums).toEqual(['R01GM123456', 'R01GM1234*']);
  });

  it('an unrecognizable project number -> INVALID_PARAMS before any request', async () => {
    await setup([routes.publications(reporterPage([]))]);
    const err = toolError(await t.call('get_publications', { criteria: { project_nums: ['ABC'] } }));
    expect(err.code).toBe('INVALID_PARAMS');
    expect(err.message).toContain('"ABC" is not a recognizable NIH project number');
    expect(t.requests).toHaveLength(0);
  });

  it.each([
    ['empty criteria', { criteria: {} }, /at least one of core_project_nums/],
    ['non-numeric pmid', { criteria: { pmids: ['PMC123'] } }, /criteria\.pmids\[0\]/],
    ['negative pmid', { criteria: { pmids: [-5] } }, /criteria\.pmids\[0\]/],
    ['offset + limit beyond the 10,000 window', { criteria: { pmids: [1] }, pagination: { offset: 9_990, limit: 25 } }, /cannot exceed 10,000/],
    ['unknown criteria key', { criteria: { pmid: [1] } }, /Unrecognized key/],
    ['empty pmid list', { criteria: { pmids: [] } }, /pmids/],
  ])('rejects %s without calling the API', async (_label, args, pattern) => {
    await setup([routes.publications(reporterPage([]))]);
    inputError(await t.call('get_publications', args), pattern);
    expect(t.requests).toHaveLength(0);
  });
});
