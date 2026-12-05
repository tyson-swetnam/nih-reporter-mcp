/**
 * Unit tests for src/schemas/criteria.js: the zod input schema for project
 * search criteria, its translation to the NIH RePORTER `criteria` body, and
 * the person-name normalizer.
 *
 * The NIH RePORTER API silently ignores unknown keys, empty arrays, one-sided
 * amount ranges and text searches without search_field (returning the whole
 * ~3M-project database), so these tests pin every guard that prevents that.
 */
import { describe, it, expect } from 'vitest';
import {
  AWARD_TYPES,
  COVID_RESPONSE,
  FUNDING_MECHANISMS,
  INT32_MAX,
  PROJECT_SORT_FIELDS,
  buildProjectCriteria,
  projectCriteriaSchema,
  projectCriteriaShape,
  projectSortSchema,
  toNameCriteria,
  isUsableName,
} from '../../src/schemas/criteria.js';

const parse = (input) => projectCriteriaSchema.safeParse(input);

/** Assert success and return the parsed data. */
function ok(input) {
  const result = parse(input);
  if (!result.success) {
    throw new Error(`expected ${JSON.stringify(input)} to parse, got: ${JSON.stringify(result.error.issues)}`);
  }
  return result.data;
}

/** Assert failure; optionally check an issue message/path matches. */
function bad(input, { message, path } = {}) {
  const result = parse(input);
  expect(result.success, `expected ${JSON.stringify(input)} to be rejected`).toBe(false);
  if (message) expect(result.error.issues.map((i) => i.message).join(' | ')).toMatch(message);
  if (path) expect(result.error.issues.map((i) => i.path.join('.'))).toContain(path);
  return result.error;
}

const FY = { fiscal_years: [2024] }; // a harmless criterion to satisfy the "non-empty" refine

describe('projectCriteriaSchema: strictness and emptiness', () => {
  it('rejects unknown top-level keys (RePORTER would silently ignore them)', () => {
    bad({ ...FY, fiscal_year: [2024] }, { message: /unrecognized/i });
    bad({ ...FY, pi_name: ['Smith'] });
    bad({ ...FY, include_fields: ['ProjectTitle'] });
  });

  it('rejects unknown keys inside nested objects', () => {
    bad({ text_search: { query: 'x', search_field: 'all' } });
    bad({ award_amount_range: { min_amount: 1, max: 5 } });
    bad({ project_start_date: { from_date: '2024-01-01', from: '2024-01-01' } });
    bad({ pi_names: [{ last_name: 'Smith', email: 'x@y' }] });
    bad({ spending_categories: { values: [1], all: true } });
  });

  it('rejects empty criteria', () => {
    bad({}, { message: /at least one search criterion/ });
  });

  it('rejects criteria whose only values are false flags', () => {
    bad({ multi_pi_only: false, exclude_subprojects: false, sub_project_only: false }, { message: /at least one search criterion/ });
    bad({ include_active_projects: false, newly_added_projects_only: false, multi_year_award_only: false });
  });

  it('does not count agency_match alone as a criterion', () => {
    bad({ agency_match: 'funding' }, { message: /at least one search criterion/ });
  });

  it.each([
    'pi_names',
    'pi_profile_ids',
    'po_names',
    'org_names',
    'org_names_exact_match',
    'org_cities',
    'org_states',
    'org_countries',
    'cong_dists',
    'dept_types',
    'organization_type',
    'fiscal_years',
    'agencies',
    'activity_codes',
    'award_types',
    'funding_mechanism',
    'opportunity_numbers',
    'covid_response',
    'project_nums',
    'appl_ids',
  ])('rejects an empty %s array (RePORTER ignores empty arrays)', (key) => {
    bad({ ...FY, [key]: [] }, { path: key });
  });

  it('rejects an empty spending_categories.values array', () => {
    bad({ spending_categories: { values: [] } });
  });

  it('rejects empty / whitespace-only strings in string lists', () => {
    bad({ org_names: [''] });
    bad({ org_names: ['   '] });
    bad({ org_cities: ['ALBUQUERQUE', ' '] });
    bad({ dept_types: [''] });
  });

  it('trims strings in string lists', () => {
    expect(ok({ org_names: ['  JOHNS HOPKINS  '] }).org_names).toEqual(['JOHNS HOPKINS']);
  });

  it('enforces max list lengths', () => {
    bad({ org_names: Array.from({ length: 101 }, (_, i) => `ORG ${i}`) });
    ok({ org_names: Array.from({ length: 100 }, (_, i) => `ORG ${i}`) });
    bad({ pi_names: Array.from({ length: 51 }, (_, i) => `Name${i}`) });
    bad({ appl_ids: Array.from({ length: 501 }, (_, i) => i + 1) });
    bad({ project_nums: Array.from({ length: 501 }, (_, i) => `R01GM${String(i).padStart(6, '0')}`) });
  });
});

describe('projectCriteriaSchema: text_search', () => {
  it('accepts a query and defaults operator to "and"', () => {
    expect(ok({ text_search: { query: 'depression' } }).text_search).toEqual({ query: 'depression', operator: 'and' });
  });

  it.each(['and', 'or', 'advanced'])('accepts operator %s', (operator) => {
    expect(ok({ text_search: { query: 'a b', operator } }).text_search.operator).toBe(operator);
  });

  it('rejects unknown operators (case-sensitive)', () => {
    bad({ text_search: { query: 'x', operator: 'AND' } });
    bad({ text_search: { query: 'x', operator: 'not' } });
  });

  it('accepts each field and combinations', () => {
    for (const f of ['projecttitle', 'abstracttext', 'terms']) ok({ text_search: { query: 'x', fields: [f] } });
    ok({ text_search: { query: 'x', fields: ['projecttitle', 'terms'] } });
  });

  it('rejects invalid fields and empty fields arrays', () => {
    bad({ text_search: { query: 'x', fields: [] } });
    bad({ text_search: { query: 'x', fields: ['all'] } });
    bad({ text_search: { query: 'x', fields: ['ProjectTitle'] } });
    bad({ text_search: { query: 'x', fields: ['title'] } });
  });

  it('requires a non-empty query of at most 1000 characters', () => {
    bad({ text_search: {} });
    bad({ text_search: { query: '' } });
    bad({ text_search: { query: '   ' } });
    bad({ text_search: { query: 'a'.repeat(1001) } });
    ok({ text_search: { query: 'a'.repeat(1000) } });
  });
});

describe('projectCriteriaSchema: people', () => {
  it('accepts name strings and name objects', () => {
    const data = ok({
      pi_names: ['John Smith', 'Smith, John A', 'Smith', { last_name: 'Abbott', first_name: 'Christopher' }, { any_name: 'abbott' }],
      po_names: ['EVANS'],
    });
    expect(data.pi_names).toHaveLength(5);
    expect(data.po_names).toEqual(['EVANS']);
  });

  it('rejects name objects without any_name, first_name or last_name', () => {
    bad({ pi_names: [{}] });
    bad({ pi_names: [{ middle_name: 'A' }] }, { message: /any_name, first_name or last_name/ });
    bad({ po_names: [{ middle_name: 'D' }] });
  });

  it('rejects empty name strings and empty name fields', () => {
    bad({ pi_names: [''] });
    bad({ pi_names: ['  '] });
    bad({ pi_names: [{ last_name: '' }] });
  });

  it('validates pi_profile_ids as positive integers (max 100)', () => {
    ok({ pi_profile_ids: [10603393] });
    bad({ pi_profile_ids: [0] });
    bad({ pi_profile_ids: [-1] });
    bad({ pi_profile_ids: [1.5] });
    bad({ pi_profile_ids: ['10603393'] });
    bad({ pi_profile_ids: Array.from({ length: 101 }, (_, i) => i + 1) });
  });

  it('accepts multi_pi_only booleans only', () => {
    ok({ multi_pi_only: true });
    bad({ ...FY, multi_pi_only: 'true' });
  });
});

describe('projectCriteriaSchema: organizations', () => {
  it('uppercases and trims org_states', () => {
    expect(ok({ org_states: [' nm ', 'Az', 'PR'] }).org_states).toEqual(['NM', 'AZ', 'PR']);
  });

  it('rejects org_states that are not 2-letter codes', () => {
    bad({ org_states: ['New Mexico'] }, { message: /2-letter postal code/ });
    bad({ org_states: ['N'] });
    bad({ org_states: ['NMX'] });
    bad({ org_states: ['N1'] });
    bad({ org_states: [''] });
  });

  it('uppercases cong_dists and enforces the XX-NN format', () => {
    expect(ok({ cong_dists: ['nm-01', ' ca-12 ', 'AK-00'] }).cong_dists).toEqual(['NM-01', 'CA-12', 'AK-00']);
    bad({ cong_dists: ['NM-1'] }, { message: /NM-01/ });
    bad({ cong_dists: ['NM01'] });
    bad({ cong_dists: ['NM-001'] });
    bad({ cong_dists: ['01'] });
    bad({ cong_dists: ['NEW-01'] });
  });

  it('accepts the remaining organization string lists', () => {
    const data = ok({
      org_names_exact_match: ['UNIVERSITY OF NEW MEXICO'],
      org_cities: ['ALBUQUERQUE'],
      org_countries: ['UNITED STATES'],
      dept_types: ['PSYCHIATRY'],
      organization_type: ['SCHOOLS OF MEDICINE'],
    });
    expect(data.org_cities).toEqual(['ALBUQUERQUE']);
  });
});

describe('projectCriteriaSchema: time', () => {
  it('validates fiscal years (integers 1985-2100)', () => {
    ok({ fiscal_years: [1985, 2024, 2100] });
    bad({ fiscal_years: [1984] });
    bad({ fiscal_years: [2101] });
    bad({ fiscal_years: [2024.5] });
    bad({ fiscal_years: ['2024'] });
  });

  it.each(['project_start_date', 'project_end_date', 'award_notice_date', 'date_added'])('validates %s ranges', (key) => {
    ok({ [key]: { from_date: '2024-01-01' } });
    ok({ [key]: { to_date: '2024-12-31' } });
    ok({ [key]: { from_date: '2024-01-01', to_date: '2024-12-31' } });
    ok({ [key]: { from_date: '2024-06-01', to_date: '2024-06-01' } }); // same day is fine
    bad({ [key]: {} }, { message: /from_date, to_date, or both/ });
    bad({ [key]: { from_date: '2024-12-31', to_date: '2024-01-01' } }, { message: /on or before/ });
  });

  it.each([
    ['2023-02-29', 'non-leap Feb 29'],
    ['2024-04-31', 'April 31'],
    ['2024-13-01', 'month 13'],
    ['2024-00-10', 'month 0'],
    ['2024-1-01', 'unpadded month'],
    ['2024/01/01', 'slashes'],
    ['2024-01-01T00:00:00', 'timestamp'],
    ['01-01-2024', 'MM-DD-YYYY'],
    ['', 'empty'],
  ])('rejects invalid date %s (%s)', (value) => {
    bad({ project_start_date: { from_date: value } });
    bad({ project_end_date: { to_date: value } });
  });

  it('accepts a leap-day date', () => {
    ok({ project_start_date: { from_date: '2024-02-29' } });
  });

  it('accepts include_active_projects and newly_added_projects_only flags', () => {
    ok({ include_active_projects: true });
    ok({ newly_added_projects_only: true });
  });
});

describe('projectCriteriaSchema: funding', () => {
  it('uppercases agencies and enforces 2-20 characters', () => {
    expect(ok({ agencies: ['nimh', ' NCI ', 'AllCDC'] }).agencies).toEqual(['NIMH', 'NCI', 'ALLCDC']);
    bad({ agencies: ['N'] });
    bad({ agencies: ['X'.repeat(21)] });
  });

  it('accepts agency_match values only together with agencies', () => {
    for (const m of ['admin', 'funding', 'admin_or_funding']) ok({ agencies: ['NCI'], agency_match: m });
    bad({ ...FY, agency_match: 'funding' }, { message: /agency_match requires agencies/ });
    bad({ agencies: ['NCI'], agency_match: 'both' });
    bad({ agencies: ['NCI'], agency_match: 'Funding' });
  });

  it('uppercases activity codes and requires exactly 3 characters', () => {
    expect(ok({ activity_codes: ['r01', ' u54 ', 'K99'] }).activity_codes).toEqual(['R01', 'U54', 'K99']);
    bad({ activity_codes: ['R1'] }, { message: /exactly 3 characters/ });
    bad({ activity_codes: ['R011'] });
    bad({ activity_codes: ['R0*'] });
    bad({ activity_codes: ['R-1'] });
  });

  it('accepts every award type code (as strings) and rejects others', () => {
    expect(Object.keys(AWARD_TYPES).sort()).toEqual(['1', '2', '3', '4', '4C', '4N', '5', '6', '7', '8', '9']);
    ok({ award_types: Object.keys(AWARD_TYPES) });
    bad({ award_types: ['10'] });
    bad({ award_types: ['4c'] });
    bad({ award_types: ['0'] });
  });

  it('accepts every funding mechanism code and rejects others (case-sensitive)', () => {
    expect(Object.keys(FUNDING_MECHANISMS)).toEqual(['RP', 'SB', 'RC', 'OR', 'TR', 'TI', 'CO', 'NSRDC', 'SRDC', 'IAA', 'IM', 'Other']);
    ok({ funding_mechanism: Object.keys(FUNDING_MECHANISMS) });
    bad({ funding_mechanism: ['rp'] });
    bad({ funding_mechanism: ['OTHER'] });
    bad({ funding_mechanism: ['Non-SBIR/STTR'] });
  });

  it('accepts every covid_response code and rejects wrong case', () => {
    expect(Object.keys(COVID_RESPONSE)).toEqual(['All', 'Reg-CV', 'CV', 'C3', 'C4', 'C5', 'C6']);
    ok({ covid_response: Object.keys(COVID_RESPONSE) });
    bad({ covid_response: ['all'] });
    bad({ covid_response: ['reg-cv'] });
    bad({ covid_response: ['c3'] });
    bad({ covid_response: ['C7'] });
  });

  it('validates award_amount_range bounds', () => {
    ok({ award_amount_range: { min_amount: 0 } });
    ok({ award_amount_range: { max_amount: INT32_MAX } });
    ok({ award_amount_range: { min_amount: 500_000, max_amount: 500_000 } });
    bad({ award_amount_range: {} }, { message: /min_amount, max_amount, or both/ });
    bad({ award_amount_range: { min_amount: 2, max_amount: 1 } }, { message: /min_amount must be <= max_amount/ });
    bad({ award_amount_range: { min_amount: -1 } });
    bad({ award_amount_range: { max_amount: INT32_MAX + 1 } });
    bad({ award_amount_range: { min_amount: 1.5 } });
    bad({ award_amount_range: { min_amount: '100' } });
  });

  it('validates spending_categories and defaults match_all to false', () => {
    expect(ok({ spending_categories: { values: [31, 89] } }).spending_categories).toEqual({ values: [31, 89], match_all: false });
    expect(ok({ spending_categories: { values: [0], match_all: true } }).spending_categories.match_all).toBe(true);
    bad({ spending_categories: { values: [-1] } });
    bad({ spending_categories: { values: [1.5] } });
    bad({ spending_categories: { match_all: true } });
  });

  it('accepts opportunity_numbers and multi_year_award_only', () => {
    ok({ opportunity_numbers: ['RFA-MH-18-702', 'PAR-18'] });
    ok({ multi_year_award_only: true });
  });
});

describe('projectCriteriaSchema: identifiers and subprojects', () => {
  it('accepts full, core and trailing-wildcard project numbers (trimmed)', () => {
    expect(ok({ project_nums: ['5R33MH125126-05', 'R33MH125126', ' R01GM1234* '] }).project_nums).toEqual([
      '5R33MH125126-05',
      'R33MH125126',
      'R01GM1234*',
    ]);
  });

  it('rejects leading-wildcard project numbers, even after whitespace', () => {
    bad({ project_nums: ['*GM123456'] }, { message: /Leading wildcards/ });
    bad({ project_nums: ['   *GM123456'] }, { message: /Leading wildcards/ });
  });

  it('rejects project numbers shorter than 3 characters', () => {
    bad({ project_nums: ['R0'] });
    bad({ project_nums: [''] });
  });

  it('validates appl_ids as positive integers', () => {
    ok({ appl_ids: [11010854] });
    bad({ appl_ids: [0] });
    bad({ appl_ids: ['11010854'] });
    bad({ appl_ids: [1.1] });
  });

  it('rejects exclude_subprojects together with sub_project_only', () => {
    bad({ ...FY, exclude_subprojects: true, sub_project_only: true }, { message: /cannot both be true/ });
    ok({ ...FY, exclude_subprojects: true, sub_project_only: false });
    ok({ ...FY, exclude_subprojects: false, sub_project_only: true });
  });

  it('exposes a shape whose keys match the documented tool fields', () => {
    expect(Object.keys(projectCriteriaShape).sort()).toEqual(
      [
        'text_search',
        'pi_names',
        'pi_profile_ids',
        'po_names',
        'multi_pi_only',
        'org_names',
        'org_names_exact_match',
        'org_cities',
        'org_states',
        'org_countries',
        'cong_dists',
        'dept_types',
        'organization_type',
        'fiscal_years',
        'include_active_projects',
        'project_start_date',
        'project_end_date',
        'award_notice_date',
        'date_added',
        'newly_added_projects_only',
        'agencies',
        'agency_match',
        'activity_codes',
        'award_types',
        'funding_mechanism',
        'award_amount_range',
        'opportunity_numbers',
        'spending_categories',
        'covid_response',
        'multi_year_award_only',
        'project_nums',
        'appl_ids',
        'exclude_subprojects',
        'sub_project_only',
      ].sort(),
    );
  });
});

describe('toNameCriteria', () => {
  it.each([
    ['Smith, John A', { last_name: 'Smith', first_name: 'John', middle_name: 'A' }],
    ['Smith, John', { last_name: 'Smith', first_name: 'John' }],
    ['ABBOTT, CHRISTOPHER C', { last_name: 'ABBOTT', first_name: 'CHRISTOPHER', middle_name: 'C' }],
    ['Smith, John Adam Bob', { last_name: 'Smith', first_name: 'John', middle_name: 'Adam Bob' }],
    ['Smith,John', { last_name: 'Smith', first_name: 'John' }],
    ['Smith,', { last_name: 'Smith' }],
    ['  Smith ,   John    A  ', { last_name: 'Smith', first_name: 'John', middle_name: 'A' }],
    ['John Smith', { any_name: 'John Smith' }],
    ['  John    Smith  ', { any_name: 'John Smith' }],
    ['John\tSmith', { any_name: 'John Smith' }],
    ['Smith', { any_name: 'Smith' }],
    // Split at the first comma; later commas are treated as spaces.
    ['Smith, John, A', { last_name: 'Smith', first_name: 'John', middle_name: 'A' }],
    ['Smith, John, Jr.', { last_name: 'Smith', first_name: 'John', middle_name: 'Jr.' }],
    ['Smith,,John', { last_name: 'Smith', first_name: 'John' }],
    [',,Smith', { first_name: 'Smith' }],
  ])('%j -> %j', (input, expected) => {
    expect(toNameCriteria(input)).toEqual(expected);
  });

  it('never produces an any_name containing a comma for string input', () => {
    for (const s of ['Smith, John', 'Smith,John', 'a, b c', 'x ,y']) {
      const out = toNameCriteria(s);
      expect(out.any_name).toBeUndefined();
      expect(out.last_name).not.toMatch(/,/);
    }
  });

  it('passes name objects through as a shallow copy', () => {
    const obj = { first_name: 'Christopher', last_name: 'Abbott' };
    const out = toNameCriteria(obj);
    expect(out).toEqual(obj);
    expect(out).not.toBe(obj);
    expect(toNameCriteria({ any_name: 'abbott' })).toEqual({ any_name: 'abbott' });
  });

  it('does not emit an empty last_name for ", John"', () => {
    const out = toNameCriteria(', John');
    expect(out.first_name).toBe('John');
    expect(out).not.toHaveProperty('last_name', '');
  });

  it('rejects a pi name that has no name part at all (",")', () => {
    expect(projectCriteriaSchema.safeParse({ pi_names: [','] }).success).toBe(false);
  });

  it.each([[' , '], [', ,'], [{ last_name: '*' }], [{ first_name: '-', last_name: '.' }], [{ any_name: ',' }]])(
    'rejects names that normalize to nothing usable: %j',
    (name) => {
      expect(projectCriteriaSchema.safeParse({ pi_names: [name] }).success).toBe(false);
      expect(projectCriteriaSchema.safeParse({ po_names: [name] }).success).toBe(false);
    },
  );

  it('isUsableName agrees with the normalized criteria', () => {
    expect(isUsableName('Smith')).toBe(true);
    expect(isUsableName(', John')).toBe(true);
    expect(isUsableName(',')).toBe(false);
    expect(isUsableName({ middle_name: 'A' })).toBe(false);
  });
});

describe('buildProjectCriteria', () => {
  // Each row: [description, tool criteria (as validated by the schema), exact RePORTER criteria]
  const cases = [
    [
      'text_search with default fields -> search_field "all", operator "and"',
      { text_search: { query: 'late-life depression' } },
      { advanced_text_search: { operator: 'and', search_field: 'all', search_text: 'late-life depression' } },
    ],
    [
      'text_search with explicit operator and fields (deduplicated, comma list)',
      { text_search: { query: '"deep brain" OR ECT', operator: 'advanced', fields: ['projecttitle', 'terms', 'projecttitle'] } },
      { advanced_text_search: { operator: 'advanced', search_field: 'projecttitle,terms', search_text: '"deep brain" OR ECT' } },
    ],
    [
      'text_search with all three fields',
      { text_search: { query: 'x', operator: 'or', fields: ['projecttitle', 'abstracttext', 'terms'] } },
      { advanced_text_search: { operator: 'or', search_field: 'projecttitle,abstracttext,terms', search_text: 'x' } },
    ],
    [
      'pi_names / po_names go through toNameCriteria',
      { pi_names: ['Abbott, Christopher C', 'John Smith', { last_name: 'Doe' }], po_names: ['EVANS, JOVIER'] },
      {
        pi_names: [{ last_name: 'Abbott', first_name: 'Christopher', middle_name: 'C' }, { any_name: 'John Smith' }, { last_name: 'Doe' }],
        po_names: [{ last_name: 'EVANS', first_name: 'JOVIER' }],
      },
    ],
    ['pi_profile_ids copied', { pi_profile_ids: [10603393] }, { pi_profile_ids: [10603393] }],
    ['multi_pi_only true -> true', { multi_pi_only: true }, { multi_pi_only: true }],
    [
      'organization lists copied verbatim',
      {
        org_names: ['JOHNS HOPKINS'],
        org_names_exact_match: ['UNIVERSITY OF NEW MEXICO'],
        org_cities: ['ALBUQUERQUE'],
        org_states: ['NM'],
        org_countries: ['UNITED STATES'],
        cong_dists: ['NM-01'],
        dept_types: ['PSYCHIATRY'],
        organization_type: ['SCHOOLS OF MEDICINE'],
      },
      {
        org_names: ['JOHNS HOPKINS'],
        org_names_exact_match: ['UNIVERSITY OF NEW MEXICO'],
        org_cities: ['ALBUQUERQUE'],
        org_states: ['NM'],
        org_countries: ['UNITED STATES'],
        cong_dists: ['NM-01'],
        dept_types: ['PSYCHIATRY'],
        organization_type: ['SCHOOLS OF MEDICINE'],
      },
    ],
    [
      'fiscal_years + include_active_projects',
      { fiscal_years: [2023, 2024], include_active_projects: true },
      { fiscal_years: [2023, 2024], include_active_projects: true },
    ],
    [
      'date ranges: to_date made inclusive with T23:59:59, from_date unchanged',
      {
        project_start_date: { from_date: '2021-01-01', to_date: '2021-12-31' },
        project_end_date: { to_date: '2027-01-31' },
        award_notice_date: { from_date: '2025-03-14' },
        date_added: { from_date: '2025-03-16', to_date: '2025-03-16' },
      },
      {
        project_start_date: { from_date: '2021-01-01', to_date: '2021-12-31T23:59:59' },
        project_end_date: { to_date: '2027-01-31T23:59:59' },
        award_notice_date: { from_date: '2025-03-14' },
        date_added: { from_date: '2025-03-16', to_date: '2025-03-16T23:59:59' },
      },
    ],
    ['newly_added_projects_only', { newly_added_projects_only: true }, { newly_added_projects_only: true }],
    ['agencies with no agency_match -> admin (no flags sent)', { agencies: ['NIMH'] }, { agencies: ['NIMH'] }],
    ['agency_match "admin" -> no flags sent', { agencies: ['NIMH'], agency_match: 'admin' }, { agencies: ['NIMH'] }],
    [
      'agency_match "funding" -> admin=false, funding=true',
      { agencies: ['NIMH'], agency_match: 'funding' },
      { agencies: ['NIMH'], is_agency_admin: false, is_agency_funding: true },
    ],
    [
      'agency_match "admin_or_funding" -> admin=true, funding=true',
      { agencies: ['NIMH', 'NIA'], agency_match: 'admin_or_funding' },
      { agencies: ['NIMH', 'NIA'], is_agency_admin: true, is_agency_funding: true },
    ],
    [
      'code lists copied',
      { activity_codes: ['R01', 'U54'], award_types: ['1', '4C'], funding_mechanism: ['RP', 'SB'], covid_response: ['Reg-CV', 'C3'] },
      { activity_codes: ['R01', 'U54'], award_types: ['1', '4C'], funding_mechanism: ['RP', 'SB'], covid_response: ['Reg-CV', 'C3'] },
    ],
    [
      'award_amount_range min only -> max filled with INT32_MAX',
      { award_amount_range: { min_amount: 1_000_000 } },
      { award_amount_range: { min_amount: 1_000_000, max_amount: 2_147_483_647 } },
    ],
    [
      'award_amount_range max only -> min filled with 0',
      { award_amount_range: { max_amount: 250_000 } },
      { award_amount_range: { min_amount: 0, max_amount: 250_000 } },
    ],
    [
      'award_amount_range both bounds preserved (including 0)',
      { award_amount_range: { min_amount: 0, max_amount: 0 } },
      { award_amount_range: { min_amount: 0, max_amount: 0 } },
    ],
    ['opportunity_numbers copied', { opportunity_numbers: ['RFA-MH-18-702'] }, { opportunity_numbers: ['RFA-MH-18-702'] }],
    [
      'spending_categories match_all defaults to false when absent',
      { spending_categories: { values: [31, 89] } },
      { spending_categories: { values: [31, 89], match_all: false } },
    ],
    [
      'spending_categories match_all true preserved',
      { spending_categories: { values: [31], match_all: true } },
      { spending_categories: { values: [31], match_all: true } },
    ],
    ['multi_year_award_only -> multi_year_award_flag', { multi_year_award_only: true }, { multi_year_award_flag: true }],
    [
      'identifiers copied',
      { project_nums: ['R33MH125126', 'R01GM1234*'], appl_ids: [11010854] },
      { project_nums: ['R33MH125126', 'R01GM1234*'], appl_ids: [11010854] },
    ],
    ['exclude_subprojects', { fiscal_years: [2024], exclude_subprojects: true }, { fiscal_years: [2024], exclude_subprojects: true }],
    ['sub_project_only', { project_nums: ['U54MD007586'], sub_project_only: true }, { project_nums: ['U54MD007586'], sub_project_only: true }],
    [
      'boolean false flags are omitted entirely',
      {
        fiscal_years: [2024],
        multi_pi_only: false,
        include_active_projects: false,
        newly_added_projects_only: false,
        multi_year_award_only: false,
        exclude_subprojects: false,
        sub_project_only: false,
      },
      { fiscal_years: [2024] },
    ],
  ];

  it.each(cases)('%s', (_label, input, expected) => {
    expect(buildProjectCriteria(input)).toEqual(expected);
  });

  it('produces the same output for schema-parsed input (defaults applied)', () => {
    for (const [, input, expected] of cases) {
      const parsed = projectCriteriaSchema.safeParse(input);
      // agency-less / flag-only rows are still valid criteria
      expect(parsed.success).toBe(true);
      expect(buildProjectCriteria(parsed.data)).toEqual(expected);
    }
  });

  it('never sends is_agency_admin=false together with is_agency_funding=false', () => {
    for (const agency_match of [undefined, 'admin', 'funding', 'admin_or_funding']) {
      const out = buildProjectCriteria({ agencies: ['NCI'], agency_match });
      expect(out.is_agency_admin === false && out.is_agency_funding === false).toBe(false);
    }
  });

  it('ignores agency_match when no agencies are given', () => {
    expect(buildProjectCriteria({ fiscal_years: [2024], agency_match: 'funding' })).toEqual({ fiscal_years: [2024] });
  });

  it('always sends search_field with a text search (otherwise RePORTER ignores it)', () => {
    for (const fields of [undefined, [], ['terms']]) {
      const out = buildProjectCriteria({ text_search: { query: 'x', fields } });
      expect(out.advanced_text_search.search_field).toMatch(/^(all|[a-z]+(,[a-z]+)*)$/);
    }
    // explicit empty array (not reachable through the schema) falls back to "all"
    expect(buildProjectCriteria({ text_search: { query: 'x', fields: [] } }).advanced_text_search.search_field).toBe('all');
  });

  it('never emits a criteria key whose value is an empty array or undefined', () => {
    const out = buildProjectCriteria({
      text_search: { query: 'x' },
      pi_names: ['A B'],
      fiscal_years: [2024],
      agencies: ['NCI'],
      award_amount_range: { min_amount: 1 },
      spending_categories: { values: [1] },
    });
    for (const [k, v] of Object.entries(out)) {
      expect(v, k).not.toBeUndefined();
      if (Array.isArray(v)) expect(v.length, k).toBeGreaterThan(0);
    }
  });

  it('does not emit any tool-only key names', () => {
    const out = buildProjectCriteria({
      text_search: { query: 'x' },
      agencies: ['NCI'],
      agency_match: 'funding',
      multi_year_award_only: true,
      fiscal_years: [2024],
    });
    expect(out).not.toHaveProperty('text_search');
    expect(out).not.toHaveProperty('agency_match');
    expect(out).not.toHaveProperty('multi_year_award_only');
  });

  it('does not let a comma-containing any_name object reach RePORTER (matches nothing)', () => {
    // RePORTER's pi_names.any_name matches nothing when it contains a comma.
    // The string form is normalized by toNameCriteria; the object form should
    // either be rejected by the schema or normalized the same way.
    const input = { pi_names: [{ any_name: 'Smith, John' }] };
    const parsed = projectCriteriaSchema.safeParse(input);
    if (!parsed.success) return; // rejected: acceptable
    const out = buildProjectCriteria(parsed.data);
    expect(out.pi_names[0].any_name ?? '').not.toMatch(/,/);
  });
});

describe('PROJECT_SORT_FIELDS', () => {
  // RePORTER sort_field values verified (live, 2026-12) to sort correctly.
  // project_num and project_title return HTTP 500 and must never appear.
  const VERIFIED_SORTABLE = [
    'fiscal_year',
    'award_amount',
    'direct_cost_amt',
    'indirect_cost_amt',
    'project_start_date',
    'project_end_date',
    'award_notice_date',
    'budget_start',
    'budget_end',
    'date_added',
    'appl_id',
    'core_project_num',
    'activity_code',
    'mechanism_code_dc',
    'agency_ic_admin.abbreviation',
    'contact_pi_name',
    'principal_investigators.last_name',
    'org_name',
    'organization.org_state',
    'cong_dist',
    'is_active',
  ];

  it('maps every public sort name to a verified-sortable RePORTER field', () => {
    for (const [name, field] of Object.entries(PROJECT_SORT_FIELDS)) {
      expect(VERIFIED_SORTABLE, `${name} -> ${field}`).toContain(field);
    }
  });

  it('covers exactly the verified list, with no duplicates', () => {
    const values = Object.values(PROJECT_SORT_FIELDS);
    expect(new Set(values).size).toBe(values.length);
    expect([...values].sort()).toEqual([...VERIFIED_SORTABLE].sort());
  });

  it('never exposes fields that make RePORTER return HTTP 500', () => {
    const all = [...Object.keys(PROJECT_SORT_FIELDS), ...Object.values(PROJECT_SORT_FIELDS)];
    expect(all).not.toContain('project_num');
    expect(all).not.toContain('project_title');
  });

  it('is frozen', () => {
    expect(Object.isFrozen(PROJECT_SORT_FIELDS)).toBe(true);
  });

  it('projectSortSchema accepts public names, defaults order to desc, rejects unsortable fields', () => {
    expect(projectSortSchema.parse({ field: 'award_amount' })).toEqual({ field: 'award_amount', order: 'desc' });
    expect(projectSortSchema.parse({ field: 'funding_mechanism', order: 'asc' })).toEqual({ field: 'funding_mechanism', order: 'asc' });
    expect(projectSortSchema.safeParse({ field: 'project_num' }).success).toBe(false);
    expect(projectSortSchema.safeParse({ field: 'project_title' }).success).toBe(false);
    expect(projectSortSchema.safeParse({ field: 'mechanism_code_dc' }).success).toBe(false); // raw API name is not public
    expect(projectSortSchema.safeParse({ field: 'fiscal_year', order: 'DESC' }).success).toBe(false);
    expect(projectSortSchema.safeParse({ field: 'fiscal_year', direction: 'asc' }).success).toBe(false);
  });
});
