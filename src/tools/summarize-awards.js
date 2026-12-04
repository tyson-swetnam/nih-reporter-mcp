/**
 * summarize_awards: aggregate funding statistics over a project search.
 */
import * as z from 'zod';
import { toolResult } from '../schemas/common.js';
import { buildProjectCriteria, projectCriteriaSchema, FUNDING_MECHANISMS } from '../schemas/criteria.js';
import { summarizeAwardsOutput } from '../schemas/outputs.js';
import { toolErrorResult } from '../utils/errors.js';

const PAGE = 500;

const DIMENSIONS = Object.freeze({
  fiscal_year: (r) => [r.fiscal_year != null ? String(r.fiscal_year) : null, null],
  admin_ic: (r) => [r.agency_ic_admin?.abbreviation ?? null, r.agency_ic_admin?.name ?? null],
  organization: (r) => [r.organization?.org_name ?? null, r.organization?.org_city && r.organization?.org_state ? `${r.organization.org_city}, ${r.organization.org_state}` : null],
  org_state: (r) => [r.organization?.org_state ?? null, null],
  org_country: (r) => [r.organization?.org_country ?? null, null],
  activity_code: (r) => [r.activity_code ?? null, null],
  funding_mechanism: (r) => [r.mechanism_code_dc ?? null, r.funding_mechanism ?? FUNDING_MECHANISMS[r.mechanism_code_dc] ?? null],
  organization_type: (r) => [r.organization_type?.name ?? null, null],
  contact_pi: (r) => {
    const pi = (r.principal_investigators || []).find((p) => p.is_contact_pi) || r.principal_investigators?.[0];
    return [pi?.profile_id != null ? String(pi.profile_id) : null, pi ? (pi.full_name || `${pi.first_name ?? ''} ${pi.last_name ?? ''}`).replace(/\s+/g, ' ').trim() : null];
  },
});

const FIELDS = [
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

export const summarizeAwardsInput = z
  .object({
    criteria: projectCriteriaSchema.describe('Same filters as search_awards'),
    group_by: z
      .array(z.enum(Object.keys(DIMENSIONS)))
      .min(1)
      .max(5)
      .default(['fiscal_year', 'admin_ic'])
      .describe('Dimensions to break totals down by'),
    top_n: z.number().int().min(1).max(100).default(15).describe('Groups to return per dimension, largest funding first (fiscal_year returns all)'),
    max_records: z
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(2000)
      .describe('Maximum project-year records to analyze (500 per request at ~1 request/second)'),
  })
  .strict();

function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function aggregate(records, groupBy, topN) {
  const amounts = [];
  let total = 0;
  let withoutAmount = 0;
  const cores = new Set();
  const orgs = new Set();
  const pis = new Set();
  const groups = Object.fromEntries(groupBy.map((d) => [d, new Map()]));

  for (const r of records) {
    const amount = Number.isFinite(r.award_amount) ? r.award_amount : null;
    if (amount === null) withoutAmount += 1;
    else {
      amounts.push(amount);
      total += amount;
    }
    if (r.core_project_num) cores.add(r.core_project_num);
    if (r.organization?.org_name) orgs.add(r.organization.org_name);
    for (const pi of r.principal_investigators || []) pis.add(pi.profile_id ?? pi.full_name);

    for (const dim of groupBy) {
      const [key, label] = DIMENSIONS[dim](r);
      const k = key ?? '(unknown)';
      const g = groups[dim].get(k) || { key: k, label: label ?? null, project_count: 0, total_award_amount: 0 };
      g.project_count += 1;
      g.total_award_amount += amount ?? 0;
      if (!g.label && label) g.label = label;
      groups[dim].set(k, g);
    }
  }

  amounts.sort((a, b) => a - b);
  const out = {};
  for (const dim of groupBy) {
    let list = [...groups[dim].values()].map((g) => ({ ...g, share_of_funding: total ? Math.round((g.total_award_amount / total) * 10_000) / 10_000 : 0 }));
    if (dim === 'fiscal_year') list.sort((a, b) => a.key.localeCompare(b.key));
    else list = list.sort((a, b) => b.total_award_amount - a.total_award_amount || b.project_count - a.project_count).slice(0, topN);
    out[dim] = list;
  }

  return {
    totals: {
      project_records: records.length,
      unique_core_projects: cores.size,
      unique_organizations: orgs.size,
      unique_pis: pis.size,
      total_award_amount: total,
      mean_award_amount: amounts.length ? Math.round(total / amounts.length) : null,
      median_award_amount: median(amounts),
      records_without_amount: withoutAmount,
    },
    groups: out,
  };
}

export function createSummarizeAwardsTool({ reporter }) {
  return {
    name: 'summarize_awards',
    config: {
      title: 'Summarize NIH funding',
      description:
        'Aggregate funding statistics for a project search: total and median award amounts, unique projects / organizations / PIs, ' +
        'and breakdowns by fiscal year, administering institute, organization, state, activity code, mechanism, organization type ' +
        'or contact PI. Uses the same criteria as search_awards. Subprojects are excluded by default because their amounts are ' +
        'already included in the parent award. Large result sets are sampled up to max_records (most recent first).',
      inputSchema: summarizeAwardsInput,
      outputSchema: summarizeAwardsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    handler: async (args, extra) => {
      try {
        const signal = extra?.signal;
        const notes = [];
        const toolCriteria = { ...args.criteria };
        if (!toolCriteria.sub_project_only && toolCriteria.exclude_subprojects === undefined) {
          toolCriteria.exclude_subprojects = true;
          notes.push('Subprojects excluded to avoid double-counting (set exclude_subprojects=false to include them).');
        }
        const criteria = buildProjectCriteria(toolCriteria);
        const maxRecords = Math.min(args.max_records, 15_000);
        const progressToken = extra?._meta?.progressToken;

        const records = [];
        let total = 0;
        let requests = 0;
        for (let offset = 0; offset < maxRecords; offset += PAGE) {
          const limit = Math.min(PAGE, maxRecords - offset);
          const page = await reporter.searchProjects(
            { criteria, include_fields: FIELDS, offset, limit, sort_field: 'fiscal_year', sort_order: 'desc' },
            { signal },
          );
          requests += 1;
          total = page.meta?.total ?? 0;
          records.push(...page.results);
          if (progressToken !== undefined && extra?.sendNotification) {
            await extra
              .sendNotification({
                method: 'notifications/progress',
                params: { progressToken, progress: records.length, total: Math.min(total, maxRecords), message: `Fetched ${records.length} records` },
              })
              .catch(() => {});
          }
          if (page.results.length < limit || records.length >= total) break;
        }

        const complete = records.length >= total;
        if (!complete) {
          notes.push(
            `Analyzed the ${records.length.toLocaleString('en-US')} most recent of ${total.toLocaleString('en-US')} matching records; ` +
              'figures cover only those. Narrow the criteria (e.g. by fiscal year) or raise max_records for complete totals.',
          );
        }

        const { totals, groups } = aggregate(records, args.group_by, args.top_n);
        return toolResult({
          meta: {
            matching_records: total,
            analyzed_records: records.length,
            complete,
            requests_made: requests,
            ...(notes.length ? { note: notes.join(' ') } : {}),
          },
          request: criteria,
          totals,
          groups,
        });
      } catch (error) {
        return toolErrorResult(error);
      }
    },
  };
}
