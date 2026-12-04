/**
 * Transform raw NIH RePORTER records into compact, model-friendly objects.
 *
 * Field names here are verified against live API responses (see
 * tests/fixtures). Missing values are normalized to `null` so consumers can
 * rely on a stable shape.
 */

const nil = (v) => (v === undefined || v === '' ? null : v);

/** Collapse runs of whitespace ("JANE ELLEN  SMITH" -> "JANE ELLEN SMITH"). */
export const squish = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() || null : nil(v));

/** "2021-02-04T00:00:00" -> "2021-02-04" */
export function toDate(value) {
  if (!value || typeof value !== 'string') return null;
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

/** "<Brain><Aging>" -> ["Brain", "Aging"] */
export function parseAngleTerms(value) {
  if (!value || typeof value !== 'string') return [];
  return [...value.matchAll(/<([^<>]+)>/g)].map((m) => m[1].trim()).filter(Boolean);
}

/** "a;b; c" -> ["a","b","c"] */
export function parseDelimited(value, delimiter = ';') {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
}

function transformPI(pi) {
  const name = pi.full_name || [pi.first_name, pi.middle_name, pi.last_name].filter(Boolean).join(' ');
  return {
    name: squish(name),
    first_name: nil(pi.first_name),
    middle_name: nil(pi.middle_name),
    last_name: nil(pi.last_name),
    profile_id: nil(pi.profile_id),
    is_contact_pi: Boolean(pi.is_contact_pi),
    title: nil(pi.title),
  };
}

function transformOrganization(org, orgType) {
  if (!org) return null;
  return {
    name: nil(org.org_name),
    city: nil(org.org_city),
    state: nil(org.org_state),
    country: nil(org.org_country),
    zipcode: nil(org.org_zipcode),
    department_type: nil(org.dept_type),
    organization_type: nil(orgType?.name),
    uei: nil(org.primary_uei),
    duns: nil(org.primary_duns),
    ipf_code: nil(org.org_ipf_code),
  };
}

/**
 * Compact project summary: everything needed to identify, rank and cite a
 * project, without long free-text fields.
 *
 * @param {object} raw - Raw RePORTER project record
 */
export function toProjectSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pis = (raw.principal_investigators || []).map(transformPI);
  const contact = pis.find((p) => p.is_contact_pi) || pis[0];
  return {
    appl_id: nil(raw.appl_id),
    project_num: nil(raw.project_num),
    core_project_num: nil(raw.core_project_num),
    subproject_id: nil(raw.subproject_id),
    title: nil(raw.project_title),
    fiscal_year: nil(raw.fiscal_year),
    award_amount: raw.award_amount ?? null,
    activity_code: nil(raw.activity_code),
    agency_ic_admin: nil(raw.agency_ic_admin?.abbreviation),
    contact_pi: squish(contact?.name ?? raw.contact_pi_name),
    pi_names: pis.map((p) => p.name).filter(Boolean),
    organization: nil(raw.organization?.org_name),
    org_city: nil(raw.organization?.org_city),
    org_state: nil(raw.organization?.org_state),
    org_country: nil(raw.organization?.org_country),
    project_start_date: toDate(raw.project_start_date),
    project_end_date: toDate(raw.project_end_date),
    is_active: raw.is_active ?? null,
    reporter_url: nil(raw.project_detail_url),
  };
}

/**
 * Full project detail including abstract, PIs, program officers, costs,
 * terms and spending categories.
 *
 * @param {object} raw - Raw RePORTER project record
 */
export function toProjectDetail(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const split = raw.project_num_split || {};
  const study = raw.full_study_section || null;
  return {
    ...toProjectSummary(raw),
    abstract: nil(raw.abstract_text),
    public_health_relevance: nil(raw.phr_text),
    principal_investigators: (raw.principal_investigators || []).map(transformPI),
    program_officers: (raw.program_officers || []).map((po) => ({
      name: squish(po.full_name || [po.first_name, po.middle_name, po.last_name].filter(Boolean).join(' ')),
      first_name: nil(po.first_name),
      last_name: nil(po.last_name),
    })),
    organization_detail: transformOrganization(raw.organization, raw.organization_type),
    funding: {
      award_amount: raw.award_amount ?? null,
      direct_cost: raw.direct_cost_amt ?? null,
      indirect_cost: raw.indirect_cost_amt ?? null,
      funding_mechanism: nil(raw.funding_mechanism),
      mechanism_code: nil(raw.mechanism_code_dc),
      cfda_code: nil(raw.cfda_code),
      arra_funded: raw.arra_funded === 'Y' ? true : raw.arra_funded === 'N' ? false : null,
      covid_response: Array.isArray(raw.covid_response) ? raw.covid_response : raw.covid_response ? [raw.covid_response] : [],
      ic_fundings: (raw.agency_ic_fundings || []).map((f) => ({
        fiscal_year: nil(f.fy),
        ic: nil(f.abbreviation),
        ic_name: nil(f.name),
        total_cost: f.total_cost ?? null,
        direct_cost: f.direct_cost_ic ?? null,
        indirect_cost: f.indirect_cost_ic ?? null,
      })),
    },
    agency: {
      code: nil(raw.agency_code),
      admin_ic: nil(raw.agency_ic_admin?.abbreviation),
      admin_ic_name: nil(raw.agency_ic_admin?.name),
    },
    award: {
      application_type: nil(split.appl_type_code ?? raw.award_type),
      activity_code: nil(raw.activity_code),
      ic_code: nil(split.ic_code),
      serial_num: nil(split.serial_num),
      support_year: nil(split.support_year),
      suffix: nil(split.suffix_code),
      opportunity_number: nil(raw.opportunity_number),
      award_notice_date: toDate(raw.award_notice_date),
      budget_start: toDate(raw.budget_start),
      budget_end: toDate(raw.budget_end),
      is_new: raw.is_new ?? null,
      multiyear_award: raw.multiyear_award_flag === 'Y' ? true : raw.multiyear_award_flag === 'N' ? false : null,
    },
    study_section: study
      ? { code: nil(study.srg_code), name: nil(study.name) }
      : null,
    congressional_district: nil(raw.cong_dist),
    geo: raw.geo_lat_lon ? { lat: raw.geo_lat_lon.lat ?? null, lon: raw.geo_lat_lon.lon ?? null } : null,
    terms: parseAngleTerms(raw.terms),
    preferred_terms: parseDelimited(raw.pref_terms, ';'),
    spending_categories: parseDelimited(raw.spending_categories_desc, ';'),
    spending_category_ids: Array.isArray(raw.spending_categories) ? raw.spending_categories : [],
    date_added: toDate(raw.date_added),
  };
}

/**
 * Build pagination metadata from the RePORTER `meta` block.
 */
export function toPageMeta(meta, { offset, limit, returned, maxWindow }) {
  const total = Number.isFinite(meta?.total) ? meta.total : 0;
  const nextOffset = offset + returned;
  const hasMore = nextOffset < total;
  return {
    total,
    offset,
    limit,
    returned,
    has_more: hasMore,
    next_offset: hasMore && nextOffset < maxWindow ? nextOffset : null,
    ...(total > maxWindow
      ? { note: `Only the first ${maxWindow.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} matches can be paged; narrow the criteria to see the rest.` }
      : {}),
  };
}
