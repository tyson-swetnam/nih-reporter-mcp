/**
 * LIVE: every PROJECT_SORT_FIELDS entry is accepted by NIH RePORTER and
 * actually orders the results (verified on the transformed output wherever the
 * sorted field is readable). Unsupported sort fields make the API return
 * HTTP 500, so a wrong mapping fails loudly here.
 *
 * desc is tested for every field; asc for a handful (NIH rate budget).
 */
import { describe, expect, it } from 'vitest';
import { PROJECT_SORT_FIELDS } from '../../src/schemas/criteria.js';
import { searchAwards, upper, useLiveSuite } from './helpers.js';

useLiveSuite('sorting');

// Varied states, districts, ICs, orgs, dates and amounts; ~1000 records.
const BASE = { activity_codes: ['R33'], fiscal_years: [2023, 2024] };
// For fields that are constant within BASE (activity code / mechanism).
const MIXED = { org_states: ['NM'], fiscal_years: [2024] };

const contactPi = (r) => {
  const p = r.principal_investigators.find((x) => x.is_contact_pi) ?? r.principal_investigators[0];
  return p ? upper(`${p.last_name ?? ''}, ${p.first_name ?? ''}`) : null;
};
const lastNames = (r) => r.principal_investigators.map((p) => upper(p.last_name)).filter(Boolean).sort();

/**
 * field -> { get(record, order) -> comparable | null | undefined (= not checkable), base? }
 * Multi-valued fields sort by the max value for desc and the min for asc (Elasticsearch semantics).
 */
const READERS = {
  fiscal_year: { get: (r) => r.fiscal_year },
  award_amount: { get: (r) => r.award_amount },
  direct_cost_amt: { get: (r) => r.funding.direct_cost },
  indirect_cost_amt: { get: (r) => r.funding.indirect_cost },
  project_start_date: { get: (r) => r.project_start_date },
  project_end_date: { get: (r) => r.project_end_date },
  award_notice_date: { get: (r) => r.award.award_notice_date },
  budget_start: { get: (r) => r.award.budget_start },
  budget_end: { get: (r) => r.award.budget_end },
  date_added: { get: (r) => r.date_added },
  appl_id: { get: (r) => r.appl_id },
  core_project_num: { get: (r) => r.core_project_num },
  activity_code: { get: (r) => r.activity_code, base: MIXED },
  funding_mechanism: { get: (r) => r.funding.mechanism_code, base: MIXED },
  admin_ic: { get: (r) => r.agency_ic_admin },
  contact_pi_name: { get: contactPi },
  pi_last_name: { get: (r, order) => (order === 'desc' ? lastNames(r).at(-1) : lastNames(r)[0]) ?? null },
  org_name: { get: (r) => r.organization },
  org_state: { get: (r) => r.org_state },
  cong_dist: { get: (r) => r.congressional_district },
  is_active: { get: (r) => (r.is_active === null ? null : Number(r.is_active)) },
};

const ASC_FIELDS = ['award_amount', 'appl_id', 'project_end_date', 'org_state', 'core_project_num'];

// High-cardinality fields: 15 sorted records must not all share one value.
const VARIED = new Set([
  'award_amount',
  'direct_cost_amt',
  'indirect_cost_amt',
  'project_start_date',
  'project_end_date',
  'appl_id',
  'core_project_num',
  'contact_pi_name',
  'pi_last_name',
  'org_name',
]);

function expectMonotonic(values, order, label, varied) {
  const known = values.filter((v) => v !== null && v !== undefined);
  expect(known.length, `${label}: too few non-null values to check`).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < known.length; i += 1) {
    const [a, b] = [known[i - 1], known[i]];
    const ok = order === 'asc' ? a <= b : a >= b;
    expect(ok, `${label}: ${JSON.stringify(a)} then ${JSON.stringify(b)} in ${JSON.stringify(known)}`).toBe(true);
  }
  // A real sort over a varied set should not be constant.
  if (varied) expect(new Set(known.map(String)).size, `${label}: values are all identical`).toBeGreaterThan(1);
}

it('every public sort field has a reader in this test', () => {
  expect(Object.keys(READERS).sort()).toEqual(Object.keys(PROJECT_SORT_FIELDS).sort());
});

const cases = [
  ...Object.keys(PROJECT_SORT_FIELDS).map((field) => [field, 'desc']),
  ...ASC_FIELDS.map((field) => [field, 'asc']),
];

describe.each(cases)('sort %s %s', (field, order) => {
  it('is accepted by the API and orders the records', async () => {
    const reader = READERS[field];
    const res = await searchAwards(reader.base ?? BASE, { limit: 15, detail: 'full', sort: { field, order } });
    expect(res.meta.sort).toBe(`${field} ${order}`);
    expect(res.meta.sorted_by_relevance).toBe(false);
    expect(res.results.length).toBe(15);
    expectMonotonic(
      res.results.map((r) => reader.get(r, order)),
      order,
      `${field} ${order}`,
      VARIED.has(field),
    );
  });
});
