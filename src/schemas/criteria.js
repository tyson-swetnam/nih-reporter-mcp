/**
 * Project search criteria: input schema + translation to the NIH RePORTER
 * request body.
 *
 * Every rule below was verified against the live API (2026-12). The API is
 * permissive in dangerous ways, so this layer exists to prevent silent
 * failures:
 *   - unknown keys, empty arrays, a one-sided award_amount_range, or a text
 *     search without search_field are all SILENTLY IGNORED by the API,
 *     which then returns the whole database (~3M projects);
 *   - is_agency_admin=false + is_agency_funding=false drops the agency filter;
 *   - org_states / cong_dists / covid_response are case-sensitive;
 *   - "Last, First" in any_name matches nothing;
 *   - to_date is compared as midnight, so a same-day range misses timestamps.
 */
import * as z from 'zod';
import { dateRange, fiscalYear, nonEmptyString, stringList } from './common.js';

export const INT32_MAX = 2_147_483_647;

export const FUNDING_MECHANISMS = Object.freeze({
  RP: 'Non-SBIR/STTR research projects',
  SB: 'SBIR/STTR small business awards',
  RC: 'Research centers',
  OR: 'Other research-related',
  TR: 'Training, individual',
  TI: 'Training, institutional',
  CO: 'Construction grants',
  NSRDC: 'R&D contracts (non-SBIR/STTR)',
  SRDC: 'SBIR/STTR R&D contracts',
  IAA: 'Interagency agreements',
  IM: 'Intramural research',
  Other: 'Other / unknown mechanisms',
});

export const AWARD_TYPES = Object.freeze({
  1: 'New',
  2: 'Competing continuation (renewal)',
  3: 'Supplement',
  4: 'Extension (4C or 4N)',
  '4C': 'Competing extension',
  '4N': 'Non-competing extension',
  5: 'Non-competing continuation',
  6: 'Change of organization status (successor-in-interest)',
  7: 'Change of grantee or training institution',
  8: 'Change of institute or center (non-competing)',
  9: 'Change of institute or center (competing)',
});

export const COVID_RESPONSE = Object.freeze({
  All: 'Any COVID-19 related funding',
  'Reg-CV': 'Regular appropriations, COVID-19 research',
  CV: 'Coronavirus Preparedness and Response Supplemental Appropriations Act, 2020',
  C3: 'CARES Act',
  C4: 'Paycheck Protection Program and Health Care Enhancement Act',
  C5: 'Coronavirus Response and Relief Supplemental Appropriations Act, 2021',
  C6: 'American Rescue Plan Act of 2021',
});

/** Public sort name -> RePORTER sort_field. Only fields verified to sort correctly. */
export const PROJECT_SORT_FIELDS = Object.freeze({
  fiscal_year: 'fiscal_year',
  award_amount: 'award_amount',
  direct_cost_amt: 'direct_cost_amt',
  indirect_cost_amt: 'indirect_cost_amt',
  project_start_date: 'project_start_date',
  project_end_date: 'project_end_date',
  award_notice_date: 'award_notice_date',
  budget_start: 'budget_start',
  budget_end: 'budget_end',
  date_added: 'date_added',
  appl_id: 'appl_id',
  core_project_num: 'core_project_num',
  activity_code: 'activity_code',
  funding_mechanism: 'mechanism_code_dc',
  admin_ic: 'agency_ic_admin.abbreviation',
  contact_pi_name: 'contact_pi_name',
  pi_last_name: 'principal_investigators.last_name',
  org_name: 'org_name',
  org_state: 'organization.org_state',
  cong_dist: 'cong_dist',
  is_active: 'is_active',
});

const HAS_NAME_CHAR = /[\p{L}\p{N}]/u;
const nameString = nonEmptyString.refine((s) => HAS_NAME_CHAR.test(s), 'Name must contain at least one letter or digit');

const nameObject = z
  .object({
    any_name: nameString.optional().describe('Matches first, middle or last name; tokens are ANDed substrings. "Last, First" is split automatically.'),
    first_name: nameString.optional(),
    middle_name: nameString.optional(),
    last_name: nameString.optional(),
  })
  .strict()
  .refine((n) => n.any_name || n.first_name || n.last_name, { message: 'Provide any_name, first_name or last_name' });

/** A name is usable only if normalization leaves a first, last or any name (RePORTER ignores an empty name object). */
export const isUsableName = (name) => {
  const n = toNameCriteria(name);
  return [n.any_name, n.first_name, n.last_name].some((v) => typeof v === 'string' && HAS_NAME_CHAR.test(v));
};
const usableName = (schema) => schema.refine(isUsableName, 'Name has no usable part; use "First Last" or "Last, First"');

const personNames = (who) =>
  z
    .array(z.union([usableName(nameString), usableName(nameObject)]))
    .min(1)
    .max(50)
    .describe(
      `${who} names. Strings may be "First Last", "Last, First" or a single name; matching is a case-insensitive ` +
        'substring match on each word. Objects {first_name, last_name, middle_name, any_name} are also accepted. Multiple names are ORed.',
    );

const textSearch = z
  .object({
    query: nonEmptyString
      .max(1000)
      .describe('Words to search. Use "double quotes" for exact phrases. With operator "advanced", AND / OR / NOT and parentheses are supported.'),
    operator: z
      .enum(['and', 'or', 'advanced'])
      .default('and')
      .describe('"and": all words must match (default); "or": any word; "advanced": boolean expression in query'),
    fields: z
      .array(z.enum(['projecttitle', 'abstracttext', 'terms']))
      .min(1)
      .optional()
      .describe('Fields to search: project title, abstract, and/or indexed terms. Omit to search all three.'),
  })
  .strict()
  .describe('Full-text search over project titles, abstracts and terms. Whole words only (no stemming or wildcards).');

const amountRange = z
  .object({
    min_amount: z.number().int().min(0).max(INT32_MAX).optional().describe('Minimum award amount in USD (inclusive)'),
    max_amount: z.number().int().min(0).max(INT32_MAX).optional().describe('Maximum award amount in USD (inclusive)'),
  })
  .strict()
  .refine((r) => r.min_amount !== undefined || r.max_amount !== undefined, { message: 'Provide min_amount, max_amount, or both' })
  .refine((r) => r.min_amount === undefined || r.max_amount === undefined || r.min_amount <= r.max_amount, {
    message: 'min_amount must be <= max_amount',
  });

const upper = (s) => s.toUpperCase();

export const projectCriteriaShape = {
  // --- Text -----------------------------------------------------------------
  text_search: textSearch.optional(),

  // --- People ---------------------------------------------------------------
  pi_names: personNames('Principal investigator').optional(),
  pi_profile_ids: z.array(z.number().int().positive()).min(1).max(100).optional().describe('NIH PI profile IDs (exact)'),
  po_names: personNames('Program officer').optional(),
  multi_pi_only: z.boolean().optional().describe('true: only projects with multiple PIs'),

  // --- Organizations --------------------------------------------------------
  org_names: stringList(
    'Organization names. Every word must appear in the name (case-insensitive, any order), e.g. "JOHNS HOPKINS"; ' +
      '"NEW MEXICO HEALTH" also matches "NEW MEXICO STATE DEPARTMENT OF HEALTH". Use org_names_exact_match for one specific organization.',
  ).optional(),
  org_names_exact_match: stringList('Exact organization names (case-insensitive), e.g. "UNIVERSITY OF NEW MEXICO"').optional(),
  org_cities: stringList('Organization cities; case-insensitive prefix match').optional(),
  org_states: z
    .array(
      z
        .string()
        .trim()
        .transform(upper)
        .pipe(z.string().regex(/^[A-Z]{2}$/, 'State must be a 2-letter postal code')),
    )
    .min(1)
    .max(60)
    .optional()
    .describe('US state / territory postal codes, e.g. ["NM", "AZ"]'),
  org_countries: stringList('Full country names, e.g. "UNITED STATES", "CANADA"').optional(),
  cong_dists: z
    .array(
      z
        .string()
        .trim()
        .transform(upper)
        .pipe(z.string().regex(/^[A-Z]{2}-\d{2}$/, 'Congressional district must look like "NM-01"')),
    )
    .min(1)
    .max(100)
    .optional()
    .describe('Congressional districts, e.g. ["NM-01", "CA-12"]'),
  dept_types: stringList('Department types, exact (case-insensitive), e.g. "PSYCHIATRY", "BIOCHEMISTRY"').optional(),
  organization_type: stringList('Organization type names, exact (case-insensitive), e.g. "SCHOOLS OF MEDICINE", "Domestic For-Profits"').optional(),

  // --- Time -----------------------------------------------------------------
  fiscal_years: z.array(fiscalYear).min(1).max(50).optional().describe('Fiscal years, e.g. [2023, 2024]'),
  include_active_projects: z
    .boolean()
    .optional()
    .describe(
      'true: ALSO include currently active projects from other fiscal years. With fiscal_years this WIDENS results ' +
        '(union); on its own it returns only active projects.',
    ),
  project_start_date: dateRange.optional().describe('Project start date range (inclusive)'),
  project_end_date: dateRange.optional().describe('Project end date range (inclusive)'),
  award_notice_date: dateRange.optional().describe('Award notice date range (inclusive)'),
  date_added: dateRange.optional().describe('Date the record was added to RePORTER (inclusive)'),
  newly_added_projects_only: z.boolean().optional().describe('true: only projects added in the most recent weekly data load'),

  // --- Funding --------------------------------------------------------------
  agencies: z
    .array(z.string().trim().min(2).max(20).transform(upper))
    .min(1)
    .max(50)
    .optional()
    .describe(
      'Agency / institute abbreviations, e.g. NIH ICs ("NCI", "NIMH", "NIGMS", "OD") or agencies ("NIH", "AHRQ", "FDA", "VA", "ALLCDC" for all CDC, ' +
        '"NIOSH", "HRSA", "SAMHSA", "ACF"). Matches the administering IC unless agency_match says otherwise.',
    ),
  agency_match: z
    .enum(['admin', 'funding', 'admin_or_funding'])
    .optional()
    .describe('How `agencies` matches: "admin" (administering IC, default), "funding" (any funding IC), or "admin_or_funding"'),
  activity_codes: z
    .array(
      z
        .string()
        .trim()
        .transform(upper)
        .pipe(z.string().regex(/^[A-Z0-9]{3}$/, 'Activity codes are exactly 3 characters, e.g. "R01"')),
    )
    .min(1)
    .max(100)
    .optional()
    .describe('Activity codes (exactly 3 characters), e.g. ["R01", "R21", "U54", "K99"]'),
  award_types: z
    .array(z.enum(Object.keys(AWARD_TYPES)))
    .min(1)
    .optional()
    .describe('Application type codes: 1=new, 2=renewal, 3=supplement, 4/4C/4N=extension, 5=non-competing continuation, 6-9=changes'),
  funding_mechanism: z
    .array(z.enum(Object.keys(FUNDING_MECHANISMS)))
    .min(1)
    .optional()
    .describe(`Funding mechanism codes: ${Object.entries(FUNDING_MECHANISMS).map(([k, v]) => `${k}=${v}`).join('; ')}`),
  award_amount_range: amountRange.optional().describe('Award amount range in USD (one or both bounds)'),
  opportunity_numbers: stringList('Funding opportunity numbers (substring match), e.g. "RFA-MH-18-702", "PAR-18"').optional(),
  spending_categories: z
    .object({
      values: z.array(z.number().int().nonnegative()).min(1).max(100).describe('NIH RCDC spending category IDs'),
      match_all: z.boolean().default(false).describe('true: project must have ALL categories; false: ANY'),
    })
    .strict()
    .optional()
    .describe('NIH Research, Condition, and Disease Categorization (RCDC) spending categories'),
  covid_response: z
    .array(z.enum(Object.keys(COVID_RESPONSE)))
    .min(1)
    .optional()
    .describe(`COVID-19 funding codes: ${Object.entries(COVID_RESPONSE).map(([k, v]) => `${k}=${v}`).join('; ')}`),
  multi_year_award_only: z.boolean().optional().describe('true: only multi-year funded awards'),

  // --- Identifiers ----------------------------------------------------------
  project_nums: z
    .array(
      z
        .string()
        .trim()
        .min(3)
        .refine((s) => !s.startsWith('*'), 'Leading wildcards are not supported; use a trailing * (e.g. "R01GM1234*")'),
    )
    .min(1)
    .max(500)
    .optional()
    .describe('Project numbers: full ("5R01GM123456-06"), core ("R01GM123456"), or with a trailing * wildcard'),
  appl_ids: z.array(z.number().int().positive()).min(1).max(500).optional().describe('NIH application IDs (exact)'),

  // --- Subprojects ----------------------------------------------------------
  exclude_subprojects: z.boolean().optional().describe('true: omit subprojects of multi-project awards (P01, U54, ...)'),
  sub_project_only: z.boolean().optional().describe('true: return only subprojects'),
};

export const projectCriteriaSchema = z
  .object(projectCriteriaShape)
  .strict()
  .refine((c) => !(c.exclude_subprojects && c.sub_project_only), {
    message: 'exclude_subprojects and sub_project_only cannot both be true',
  })
  .refine((c) => !c.agency_match || c.agencies, { message: 'agency_match requires agencies' })
  .refine((c) => Object.entries(c).some(([k, v]) => k !== 'agency_match' && v !== undefined && v !== false), {
    message:
      'Provide at least one search criterion. (An empty search would return all ~3 million projects; e.g. add fiscal_years.)',
  });

const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

/** "Smith, John A" -> {last_name, first_name, middle_name} (RePORTER's any_name matches nothing when it contains a comma). */
function splitCommaName(name) {
  // Split at the FIRST comma; later commas ("Smith, John, Jr") become spaces.
  const i = name.indexOf(',');
  const last = clean(name.slice(0, i));
  const rest = clean(name.slice(i + 1).replace(/,/g, ' '));
  const [first, ...middle] = rest.split(' ').filter(Boolean);
  const out = {};
  if (last) out.last_name = last;
  if (first) out.first_name = first;
  if (middle.length) out.middle_name = middle.join(' ');
  return out;
}

/**
 * Normalize a person-name criterion for RePORTER.
 *   "Smith, John A" -> {last_name, first_name, middle_name}
 *   "John Smith"    -> {any_name}
 *   {any_name: "Smith, John"} -> split the same way; explicit fields win
 * Empty parts are dropped.
 */
export function toNameCriteria(name) {
  if (typeof name === 'string') {
    const trimmed = clean(name);
    return trimmed.includes(',') ? splitCommaName(trimmed) : { any_name: trimmed };
  }
  const out = {};
  for (const key of ['any_name', 'first_name', 'middle_name', 'last_name']) {
    const value = clean(name?.[key]);
    if (value) out[key] = value;
  }
  if (out.any_name?.includes(',')) {
    const split = splitCommaName(out.any_name);
    delete out.any_name;
    return { ...split, ...out };
  }
  return out;
}

/** Make a date range inclusive of the whole to_date day. */
function toApiDateRange(range) {
  const out = {};
  if (range.from_date) out.from_date = range.from_date;
  if (range.to_date) out.to_date = `${range.to_date}T23:59:59`;
  return out;
}

/**
 * Translate validated tool criteria into the RePORTER `criteria` object.
 * @param {z.infer<typeof projectCriteriaSchema>} c
 */
export function buildProjectCriteria(c) {
  const out = {};
  const copy = (from, to = from) => {
    if (c[from] !== undefined) out[to] = c[from];
  };
  const flag = (from, to = from) => {
    if (c[from] === true) out[to] = true;
  };

  if (c.text_search) {
    out.advanced_text_search = {
      operator: c.text_search.operator ?? 'and',
      // search_field is mandatory: without it the API ignores the text search.
      search_field: c.text_search.fields?.length ? [...new Set(c.text_search.fields)].join(',') : 'all',
      search_text: c.text_search.query,
    };
  }

  if (c.pi_names) out.pi_names = c.pi_names.map(toNameCriteria);
  copy('pi_profile_ids');
  if (c.po_names) out.po_names = c.po_names.map(toNameCriteria);
  flag('multi_pi_only');

  copy('org_names');
  copy('org_names_exact_match');
  copy('org_cities');
  copy('org_states');
  copy('org_countries');
  copy('cong_dists');
  copy('dept_types');
  copy('organization_type');

  copy('fiscal_years');
  flag('include_active_projects');
  for (const key of ['project_start_date', 'project_end_date', 'award_notice_date', 'date_added']) {
    if (c[key]) out[key] = toApiDateRange(c[key]);
  }
  flag('newly_added_projects_only');

  if (c.agencies) {
    out.agencies = c.agencies;
    // Never send admin=false & funding=false: the API then drops the agency filter.
    if (c.agency_match === 'funding') {
      out.is_agency_admin = false;
      out.is_agency_funding = true;
    } else if (c.agency_match === 'admin_or_funding') {
      out.is_agency_admin = true;
      out.is_agency_funding = true;
    }
  }
  copy('activity_codes');
  copy('award_types');
  copy('funding_mechanism');
  if (c.award_amount_range) {
    // Both bounds are required by the API; a single bound is silently ignored.
    out.award_amount_range = {
      min_amount: c.award_amount_range.min_amount ?? 0,
      max_amount: c.award_amount_range.max_amount ?? INT32_MAX,
    };
  }
  copy('opportunity_numbers');
  if (c.spending_categories) {
    out.spending_categories = {
      values: c.spending_categories.values,
      match_all: c.spending_categories.match_all ?? false,
    };
  }
  copy('covid_response');
  flag('multi_year_award_only', 'multi_year_award_flag');

  copy('project_nums');
  copy('appl_ids');

  flag('exclude_subprojects');
  flag('sub_project_only');

  return out;
}

export const projectSortSchema = z
  .object({
    field: z
      .enum(Object.keys(PROJECT_SORT_FIELDS))
      .describe('Sort field. Without a sort, text searches are relevance-ranked and other searches list the newest applications first (appl_id desc).'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();
