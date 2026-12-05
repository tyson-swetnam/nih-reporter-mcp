/**
 * Unit tests for src/api/transformers.js, driven by real NIH RePORTER API
 * fixtures (tests/fixtures).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  parseAngleTerms,
  parseDelimited,
  squish,
  toDate,
  toPageMeta,
  toProjectDetail,
  toProjectSummary,
} from '../../src/api/transformers.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

const core = fixture('projects-core-R33MH125126.json');
const subs = fixture('projects-subprojects.json');
const [fy2025, fy2024, fy2023] = core.results;
const [meharry, cornell] = subs.results;

const SUMMARY_KEYS = [
  'appl_id',
  'project_num',
  'core_project_num',
  'subproject_id',
  'title',
  'fiscal_year',
  'award_amount',
  'activity_code',
  'agency_ic_admin',
  'contact_pi',
  'pi_names',
  'organization',
  'org_city',
  'org_state',
  'org_country',
  'project_start_date',
  'project_end_date',
  'is_active',
  'reporter_url',
];

describe('helpers', () => {
  it.each([
    ['2021-02-04T00:00:00', '2021-02-04'],
    ['2025-03-16T19:55:12', '2025-03-16'],
    ['2021-02-04', '2021-02-04'],
    ['', null],
    [null, null],
    [undefined, null],
    [20210204, null],
    ['Feb 4 2021', null],
    ['21-02-04', null],
  ])('toDate(%j) -> %j', (input, expected) => {
    expect(toDate(input)).toBe(expected);
  });

  it.each([
    ['  JANE ELLEN  SMITH ', 'JANE ELLEN SMITH'],
    ['Aize  Cao', 'Aize Cao'],
    ['a\n\tb', 'a b'],
    ['   ', null],
    ['', null],
    [undefined, null],
    [null, null],
    [0, 0],
    [42, 42],
  ])('squish(%j) -> %j', (input, expected) => {
    expect(squish(input)).toBe(expected);
  });

  it('parseAngleTerms extracts <...> terms, trims, drops empties and keeps commas', () => {
    expect(parseAngleTerms('<Brain><Aging>')).toEqual(['Brain', 'Aging']);
    expect(parseAngleTerms('< Brain >< ><Randomized, Controlled Trials>')).toEqual(['Brain', 'Randomized, Controlled Trials']);
    expect(parseAngleTerms('no brackets')).toEqual([]);
    expect(parseAngleTerms('')).toEqual([]);
    expect(parseAngleTerms(null)).toEqual([]);
    expect(parseAngleTerms(['<a>'])).toEqual([]);
  });

  it('parseDelimited splits, trims and drops empties', () => {
    expect(parseDelimited('a;b; c;;  ;d ')).toEqual(['a', 'b', 'c', 'd']);
    expect(parseDelimited('Aging; Brain Disorders', ';')).toEqual(['Aging', 'Brain Disorders']);
    expect(parseDelimited('x|y', '|')).toEqual(['x', 'y']);
    expect(parseDelimited('')).toEqual([]);
    expect(parseDelimited(undefined)).toEqual([]);
    expect(parseDelimited(5)).toEqual([]);
  });
});

describe('toProjectSummary', () => {
  it('maps the FY2025 R33MH125126 record exactly', () => {
    expect(toProjectSummary(fy2025)).toEqual({
      appl_id: 11010854,
      project_num: '5R33MH125126-05',
      core_project_num: 'R33MH125126',
      subproject_id: null,
      title: 'Electroconvulsive therapy amplitude titration for improved clinical outcomes in late-life depression',
      fiscal_year: 2025,
      award_amount: 549610,
      activity_code: 'R33',
      agency_ic_admin: 'NIMH',
      contact_pi: 'Christopher C Abbott',
      pi_names: ['Christopher C Abbott'],
      organization: 'UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR',
      org_city: 'ALBUQUERQUE',
      org_state: 'NM',
      org_country: 'UNITED STATES',
      project_start_date: '2021-02-04',
      project_end_date: '2027-01-31',
      is_active: true,
      reporter_url: 'https://reporter.nih.gov/project-details/11010854',
    });
  });

  it('maps each fiscal-year record to its own appl_id / amount / project_num', () => {
    expect([fy2025, fy2024, fy2023].map(toProjectSummary).map((s) => [s.appl_id, s.fiscal_year, s.project_num, s.award_amount])).toEqual([
      [11010854, 2025, '5R33MH125126-05', 549610],
      [10771306, 2024, '5R33MH125126-04', 688629],
      [10718292, 2023, '4R33MH125126-03', 738068],
    ]);
  });

  it('keeps subproject ids and squishes PI whitespace (subproject fixture)', () => {
    const s = toProjectSummary(meharry);
    expect(s.subproject_id).toBe('9673'); // RePORTER returns subproject_id as a string
    expect(s.project_num).toBe('5U54MD007586-38');
    expect(s.core_project_num).toBe('U54MD007586');
    expect(s.award_amount).toBe(68340);
    expect(s.contact_pi).toBe('Samuel Evans Adunyah');
    expect(s.pi_names).toEqual(['Samuel Evans Adunyah', 'Aize Cao']);
    expect(s.organization).toBe('MEHARRY MEDICAL COLLEGE');

    const c = toProjectSummary(cornell);
    expect(c.subproject_id).toBe('7012');
    expect(c.contact_pi).toBe('Avery August'); // raw full_name is "Avery  August"
    expect(c.pi_names).toEqual(['Avery August', 'Michael I. Kotlikoff']);
  });

  it('selects the PI flagged is_contact_pi, even when not first', () => {
    const raw = structuredClone(meharry);
    raw.principal_investigators.reverse();
    expect(raw.principal_investigators[0].is_contact_pi).toBe(false);
    expect(toProjectSummary(raw).contact_pi).toBe('Samuel Evans Adunyah');
  });

  it('falls back to the first PI when none is flagged as contact', () => {
    const raw = structuredClone(meharry);
    for (const pi of raw.principal_investigators) pi.is_contact_pi = false;
    raw.principal_investigators.reverse();
    expect(toProjectSummary(raw).contact_pi).toBe('Aize Cao');
  });

  it('falls back to a squished contact_pi_name when there are no PIs', () => {
    const raw = structuredClone(cornell);
    raw.principal_investigators = [];
    expect(raw.contact_pi_name).toBe('AUGUST, AVERY ');
    const s = toProjectSummary(raw);
    expect(s.contact_pi).toBe('AUGUST, AVERY');
    expect(s.pi_names).toEqual([]);
  });

  it('builds a PI name from parts when full_name is missing, skipping empty parts', () => {
    const raw = structuredClone(meharry);
    for (const pi of raw.principal_investigators) delete pi.full_name;
    expect(toProjectSummary(raw).pi_names).toEqual(['Samuel Evans Adunyah', 'Aize Cao']);
  });

  it('falls back to contact_pi_name when the contact PI has no usable name', () => {
    const raw = structuredClone(fy2025);
    raw.principal_investigators = [{ is_contact_pi: true, full_name: '  ', first_name: '', last_name: '' }];
    const s = toProjectSummary(raw);
    expect(s.contact_pi).toBe('ABBOTT, CHRISTOPHER C');
    expect(s.pi_names).toEqual([]);
  });

  it('returns null for non-object input', () => {
    expect(toProjectSummary(null)).toBeNull();
    expect(toProjectSummary(undefined)).toBeNull();
    expect(toProjectSummary('R01')).toBeNull();
    expect(toProjectSummary(5)).toBeNull();
  });

  it('is null-safe on an empty record and keeps a stable shape', () => {
    const s = toProjectSummary({});
    expect(Object.keys(s)).toEqual(SUMMARY_KEYS);
    for (const k of SUMMARY_KEYS) {
      if (k === 'pi_names') expect(s[k]).toEqual([]);
      else expect(s[k], k).toBeNull();
    }
  });

  it('normalizes empty strings to null and keeps 0 / false', () => {
    const s = toProjectSummary({ project_title: '', project_num: '', award_amount: 0, is_active: false, organization: { org_name: '' } });
    expect(s.title).toBeNull();
    expect(s.project_num).toBeNull();
    expect(s.organization).toBeNull();
    expect(s.award_amount).toBe(0);
    expect(s.is_active).toBe(false);
  });
});

describe('toProjectDetail', () => {
  it('maps the FY2025 R33MH125126 record exactly (excluding long text fields)', () => {
    const d = toProjectDetail(fy2025);
    const { abstract, public_health_relevance, terms, preferred_terms, ...rest } = d;
    expect(Array.isArray(terms) && Array.isArray(preferred_terms)).toBe(true); // checked in detail below

    expect(abstract).toBe(fy2025.abstract_text);
    expect(abstract).toMatch(/^Electroconvulsive therapy \(ECT\) stimulation parameter/);
    expect(public_health_relevance).toBe(fy2025.phr_text);

    expect(rest).toEqual({
      ...toProjectSummary(fy2025),
      principal_investigators: [
        {
          name: 'Christopher C Abbott',
          first_name: 'Christopher',
          middle_name: 'C',
          last_name: 'Abbott',
          profile_id: 10603393,
          is_contact_pi: true,
          title: 'PROFESSOR',
        },
      ],
      program_officers: [{ name: 'JOVIER D EVANS', first_name: 'JOVIER', last_name: 'EVANS' }],
      organization_detail: {
        name: 'UNIVERSITY OF NEW MEXICO HEALTH SCIS CTR',
        city: 'ALBUQUERQUE',
        state: 'NM',
        country: 'UNITED STATES',
        zipcode: '871310001',
        department_type: 'PSYCHIATRY',
        organization_type: 'SCHOOLS OF MEDICINE',
        uei: 'G389MFAYJNG9',
        duns: '829868723',
        ipf_code: '10021612',
      },
      funding: {
        award_amount: 549610,
        direct_cost: 375907,
        indirect_cost: 173703,
        funding_mechanism: 'Non-SBIR/STTR',
        mechanism_code: 'RP',
        cfda_code: '93.242',
        arra_funded: false,
        covid_response: [],
        ic_fundings: [
          {
            fiscal_year: 2025,
            ic: 'NIMH',
            ic_name: 'National Institute of Mental Health',
            total_cost: 549610,
            direct_cost: 375907,
            indirect_cost: 173703,
          },
        ],
      },
      agency: { code: 'NIH', admin_ic: 'NIMH', admin_ic_name: 'National Institute of Mental Health' },
      award: {
        application_type: '5',
        activity_code: 'R33',
        ic_code: 'MH',
        serial_num: '125126',
        support_year: '05',
        suffix: null, // "" -> null
        opportunity_number: 'RFA-MH-18-702',
        award_notice_date: '2025-03-14',
        budget_start: '2025-02-01',
        budget_end: '2027-01-31',
        is_new: false,
        multiyear_award: false,
      },
      study_section: { code: 'ZMH1', name: 'ZMH1-ERB-N(02)' },
      congressional_district: 'NM-01',
      geo: { lat: 35.090968, lon: -106.617544 },
      spending_categories: [
        'Aging',
        'Behavioral and Social Science',
        'Brain Disorders',
        'Clinical Research',
        'Clinical Trials and Supportive Activities',
        'Depression',
        'Major Depressive Disorder',
        'Mental Health',
        'Mental Illness',
        'Neurosciences',
        'Serious Mental Illness',
        'Translational Research',
      ],
      spending_category_ids: [31, 89, 118, 176, 180, 219, 2613, 443, 3445, 525, 2343, 856],
      date_added: '2025-03-16',
    });
  });

  it('parses <...> terms (keeping commas inside a term)', () => {
    const { terms } = toProjectDetail(fy2025);
    expect(terms).toHaveLength((fy2025.terms.match(/</g) || []).length);
    expect(terms.slice(0, 3)).toEqual(['Adverse effects', 'Age', 'Ammon Horn']);
    expect(terms).toContain('Randomized, Controlled Trials');
    expect(terms).toContain('Brain Research through Advancing Innovative Neurotechnologies initiative');
    expect(terms.at(-1)).toBe('verbal');
    expect(terms.every((t) => !/[<>]/.test(t))).toBe(true);
  });

  it('splits pref_terms on ";" (keeping commas inside a term)', () => {
    const { preferred_terms } = toProjectDetail(fy2025);
    expect(preferred_terms).toHaveLength(fy2025.pref_terms.split(';').length);
    expect(preferred_terms.slice(0, 4)).toEqual(['Adverse effects', 'Age', 'Anatomy', 'BRAIN initiative']);
    expect(preferred_terms).toContain('Randomized, Controlled Trials');
    expect(preferred_terms.at(-1)).toBe('verbal');
  });

  it('uses project_num_split.appl_type_code for application_type (FY2023 extension record)', () => {
    const d = toProjectDetail(fy2023);
    expect(d.award.application_type).toBe('4');
    expect(d.award.support_year).toBe('03');
    expect(d.award.budget_start).toBe('2023-02-01');
    expect(d.funding.award_amount).toBe(738068);
    // FY2023 spending categories lack "Translational Research"
    expect(d.spending_categories).toHaveLength(11);
  });

  it('maps subproject records: PI middle_name "" -> null, title "" -> null', () => {
    const d = toProjectDetail(cornell);
    expect(d.principal_investigators).toEqual([
      {
        name: 'Avery August',
        first_name: 'Avery',
        middle_name: null,
        last_name: 'August',
        profile_id: 1921631,
        is_contact_pi: true,
        title: 'PROFESSOR & DEPUTY PROVOST ',
      },
      {
        name: 'Michael I. Kotlikoff',
        first_name: 'Michael',
        middle_name: 'I.',
        last_name: 'Kotlikoff',
        profile_id: 1891169,
        is_contact_pi: false,
        title: null,
      },
    ]);
    expect(d.subproject_id).toBe('7012');
    expect(d.award.activity_code).toBe('U54');
  });

  it('builds program officer names from parts and squishes whitespace', () => {
    const raw = structuredClone(fy2025);
    raw.program_officers = [
      { first_name: 'JOVIER', middle_name: '', last_name: 'EVANS' },
      { full_name: ' JANE   DOE ', first_name: 'JANE', last_name: 'DOE' },
    ];
    expect(toProjectDetail(raw).program_officers).toEqual([
      { name: 'JOVIER EVANS', first_name: 'JOVIER', last_name: 'EVANS' },
      { name: 'JANE DOE', first_name: 'JANE', last_name: 'DOE' },
    ]);
  });

  it('handles a VA-like record with null award amount, costs, fundings and terms', () => {
    const raw = structuredClone(fy2025);
    Object.assign(raw, {
      agency_code: 'VA',
      agency_ic_admin: { code: 'BX', abbreviation: 'VA', name: 'Veterans Affairs' },
      award_amount: null,
      direct_cost_amt: null,
      indirect_cost_amt: null,
      agency_ic_fundings: null,
      program_officers: null,
      spending_categories: null,
      spending_categories_desc: null,
      terms: null,
      pref_terms: null,
      abstract_text: null,
      phr_text: '',
      full_study_section: null,
      geo_lat_lon: null,
      cong_dist: null,
      arra_funded: null,
      multiyear_award_flag: null,
    });
    const d = toProjectDetail(raw);
    expect(d.award_amount).toBeNull();
    expect(d.funding).toMatchObject({ award_amount: null, direct_cost: null, indirect_cost: null, ic_fundings: [], arra_funded: null });
    expect(d.agency).toEqual({ code: 'VA', admin_ic: 'VA', admin_ic_name: 'Veterans Affairs' });
    expect(d.program_officers).toEqual([]);
    expect(d.spending_categories).toEqual([]);
    expect(d.spending_category_ids).toEqual([]);
    expect(d.terms).toEqual([]);
    expect(d.preferred_terms).toEqual([]);
    expect(d.abstract).toBeNull();
    expect(d.public_health_relevance).toBeNull();
    expect(d.study_section).toBeNull();
    expect(d.geo).toBeNull();
    expect(d.congressional_district).toBeNull();
    expect(d.award.multiyear_award).toBeNull();
  });

  it('handles a contract-like record with null project_num_split', () => {
    const raw = structuredClone(fy2025);
    Object.assign(raw, {
      project_num: '75N95019C00012',
      core_project_num: 'N95019C00012',
      project_num_split: null,
      award_type: null,
      activity_code: 'N01',
      mechanism_code_dc: 'NSRDC',
      funding_mechanism: 'R&D Contracts',
    });
    const d = toProjectDetail(raw);
    expect(d.project_num).toBe('75N95019C00012');
    expect(d.award).toMatchObject({
      application_type: null,
      activity_code: 'N01',
      ic_code: null,
      serial_num: null,
      support_year: null,
      suffix: null,
    });
    expect(d.funding.mechanism_code).toBe('NSRDC');
  });

  it('falls back to award_type when project_num_split has no appl_type_code', () => {
    const raw = structuredClone(fy2025);
    raw.project_num_split = null;
    raw.award_type = '3';
    expect(toProjectDetail(raw).award.application_type).toBe('3');
  });

  it.each([
    [null, []],
    [undefined, []],
    ['C3', ['C3']],
    [['Reg-CV', 'C6'], ['Reg-CV', 'C6']],
  ])('normalizes covid_response %j -> %j', (value, expected) => {
    expect(toProjectDetail({ ...fy2025, covid_response: value }).funding.covid_response).toEqual(expected);
  });

  it.each([
    ['Y', true],
    ['N', false],
    [null, null],
    ['', null],
    ['X', null],
  ])('maps Y/N flag %j -> %j (arra_funded and multiyear_award)', (value, expected) => {
    const d = toProjectDetail({ ...fy2025, arra_funded: value, multiyear_award_flag: value });
    expect(d.funding.arra_funded).toBe(expected);
    expect(d.award.multiyear_award).toBe(expected);
  });

  it('keeps geo coordinates of 0 and nulls missing ones', () => {
    expect(toProjectDetail({ geo_lat_lon: { lat: 0, lon: 0 } }).geo).toEqual({ lat: 0, lon: 0 });
    expect(toProjectDetail({ geo_lat_lon: {} }).geo).toEqual({ lat: null, lon: null });
  });

  it('is null-safe on an empty record', () => {
    const d = toProjectDetail({});
    expect(d).toMatchObject({
      abstract: null,
      public_health_relevance: null,
      principal_investigators: [],
      program_officers: [],
      organization_detail: null,
      study_section: null,
      congressional_district: null,
      geo: null,
      terms: [],
      preferred_terms: [],
      spending_categories: [],
      spending_category_ids: [],
      date_added: null,
    });
    expect(d.funding).toEqual({
      award_amount: null,
      direct_cost: null,
      indirect_cost: null,
      funding_mechanism: null,
      mechanism_code: null,
      cfda_code: null,
      arra_funded: null,
      covid_response: [],
      ic_fundings: [],
    });
    expect(d.agency).toEqual({ code: null, admin_ic: null, admin_ic_name: null });
    expect(Object.values(d.award).every((v) => v === null)).toBe(true);
    for (const k of SUMMARY_KEYS) expect(d).toHaveProperty(k);
  });

  it('returns null for non-object input', () => {
    expect(toProjectDetail(null)).toBeNull();
    expect(toProjectDetail(undefined)).toBeNull();
    expect(toProjectDetail('x')).toBeNull();
  });

  it('maps an organization with no organization_type', () => {
    const d = toProjectDetail({ organization: { org_name: 'X', org_state: 'NM' } });
    expect(d.organization_detail).toEqual({
      name: 'X',
      city: null,
      state: 'NM',
      country: null,
      zipcode: null,
      department_type: null,
      organization_type: null,
      uei: null,
      duns: null,
      ipf_code: null,
    });
  });

  it('does not mutate the raw record', () => {
    const raw = structuredClone(fy2025);
    toProjectDetail(raw);
    toProjectSummary(raw);
    expect(raw).toEqual(fy2025);
  });
});

describe('toPageMeta', () => {
  const PROJECT_WINDOW = 15_000;
  const PUB_WINDOW = 10_000;

  it('maps the fixture meta: everything on one page', () => {
    expect(toPageMeta(core.meta, { offset: 0, limit: 3, returned: 3, maxWindow: PROJECT_WINDOW })).toEqual({
      total: 3,
      offset: 0,
      limit: 3,
      returned: 3,
      has_more: false,
      next_offset: null,
    });
  });

  it('reports has_more and next_offset when more pages exist', () => {
    expect(toPageMeta(subs.meta, { offset: 0, limit: 2, returned: 2, maxWindow: PROJECT_WINDOW })).toEqual({
      total: 32,
      offset: 0,
      limit: 2,
      returned: 2,
      has_more: true,
      next_offset: 2,
    });
    expect(toPageMeta({ total: 32 }, { offset: 30, limit: 2, returned: 2, maxWindow: PROJECT_WINDOW })).toMatchObject({
      has_more: false,
      next_offset: null,
    });
  });

  it('bases next_offset on the rows actually returned', () => {
    expect(toPageMeta({ total: 100 }, { offset: 10, limit: 25, returned: 20, maxWindow: PROJECT_WINDOW })).toMatchObject({
      has_more: true,
      next_offset: 30,
    });
  });

  it('nulls next_offset at the result window but keeps has_more, and adds a note', () => {
    const meta = toPageMeta({ total: 20_000 }, { offset: 14_975, limit: 25, returned: 25, maxWindow: PROJECT_WINDOW });
    expect(meta).toEqual({
      total: 20_000,
      offset: 14_975,
      limit: 25,
      returned: 25,
      has_more: true,
      next_offset: null,
      note: 'Only the first 15,000 of 20,000 matches can be paged; narrow the criteria to see the rest.',
    });
  });

  it('keeps next_offset inside the window while adding the note when total exceeds it', () => {
    const meta = toPageMeta({ total: 2_500_000 }, { offset: 0, limit: 500, returned: 500, maxWindow: PROJECT_WINDOW });
    expect(meta.next_offset).toBe(500);
    expect(meta.note).toBe('Only the first 15,000 of 2,500,000 matches can be paged; narrow the criteria to see the rest.');
  });

  it('uses the publications window when given', () => {
    const meta = toPageMeta({ total: 12_345 }, { offset: 9_990, limit: 10, returned: 10, maxWindow: PUB_WINDOW });
    expect(meta.next_offset).toBeNull();
    expect(meta.has_more).toBe(true);
    expect(meta.note).toMatch(/first 10,000 of 12,345/);
  });

  it('omits the note when total equals the window', () => {
    const meta = toPageMeta({ total: 15_000 }, { offset: 0, limit: 25, returned: 25, maxWindow: PROJECT_WINDOW });
    expect(meta).not.toHaveProperty('note');
    expect(meta.next_offset).toBe(25);
  });

  it('treats a missing or non-numeric total as 0', () => {
    for (const meta of [undefined, null, {}, { total: '5' }, { total: Number.NaN }]) {
      expect(toPageMeta(meta, { offset: 0, limit: 25, returned: 0, maxWindow: PROJECT_WINDOW })).toEqual({
        total: 0,
        offset: 0,
        limit: 25,
        returned: 0,
        has_more: false,
        next_offset: null,
      });
    }
  });

  it('reports no more pages when the offset is past the total', () => {
    expect(toPageMeta({ total: 50 }, { offset: 100, limit: 25, returned: 0, maxWindow: PROJECT_WINDOW })).toMatchObject({
      has_more: false,
      next_offset: null,
    });
  });
});
