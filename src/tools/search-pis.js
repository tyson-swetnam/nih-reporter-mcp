/**
 * search_pis: find principal investigators and summarize their NIH portfolios.
 *
 * RePORTER has no investigator endpoint, so this searches projects by PI and
 * aggregates the returned project-year records by PI profile ID.
 */
import * as z from 'zod';
import { fiscalYear, nonEmptyString, toolResult } from '../schemas/common.js';
import { buildProjectCriteria, toNameCriteria } from '../schemas/criteria.js';
import { searchPIsOutput } from '../schemas/outputs.js';
import { toProjectSummary } from '../api/transformers.js';
import { SUMMARY_INCLUDE_FIELDS } from './search-awards.js';
import { toolErrorResult } from '../utils/errors.js';

const PAGE = 500;

export const searchPIsInput = z
  .object({
    pi_name: nonEmptyString
      .max(200)
      .optional()
      .describe('Investigator name: "First Last", "Last, First" or a last name. Case-insensitive; each word matches as a substring.'),
    pi_profile_id: z.number().int().positive().optional().describe('NIH PI profile ID (exact)'),
    organization: nonEmptyString.optional().describe('Organization filter: every word must appear in the organization name (case-insensitive, any order), e.g. "UNIVERSITY OF NEW MEXICO"'),
    org_states: z
      .array(z.string().trim().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()))
      .min(1)
      .optional()
      .describe('2-letter state codes'),
    fiscal_years: z.array(fiscalYear).min(1).max(50).optional().describe('Restrict to these fiscal years'),
    max_records: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .default(500)
      .describe('Maximum project-year records to scan (500 per API request). Increase for prolific investigators.'),
    include_projects: z.boolean().default(false).describe('Include each investigator\'s project summaries (latest year per core project)'),
  })
  .strict()
  .refine((a) => a.pi_name || a.pi_profile_id, { message: 'Provide pi_name or pi_profile_id' });

/** Words a PI name must contain (mirrors the API's token AND substring matching). */
function nameTokens(name) {
  return name
    .toLowerCase()
    .replace(/,/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function matchesQuery(pi, tokens, criteria) {
  if (!tokens) return true;
  const full = `${pi.first_name ?? ''} ${pi.middle_name ?? ''} ${pi.last_name ?? ''} ${pi.full_name ?? ''}`.toLowerCase();
  if (criteria.any_name) return tokens.every((t) => full.includes(t));
  const has = (field, value) => !value || String(pi[field] ?? '').toLowerCase().includes(value.toLowerCase());
  return has('last_name', criteria.last_name) && has('first_name', criteria.first_name);
}

export function createSearchPIsTool({ reporter }) {
  return {
    name: 'search_pis',
    config: {
      title: 'Search principal investigators',
      description:
        'Find NIH principal investigators by name or profile ID and summarize each one\'s funding portfolio: organizations, ' +
        'fiscal years, core projects, number of contact-PI roles and total award amount across the scanned records ' +
        '(subproject amounts are not double-counted when the PI also holds the parent award). ' +
        'Investigators are grouped by NIH profile ID, so people with similar names are kept separate.',
      inputSchema: searchPIsInput,
      outputSchema: searchPIsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    handler: async (args, extra) => {
      try {
        const signal = extra?.signal;
        const toolCriteria = {};
        if (args.pi_name) toolCriteria.pi_names = [args.pi_name];
        if (args.pi_profile_id) toolCriteria.pi_profile_ids = [args.pi_profile_id];
        if (args.organization) toolCriteria.org_names = [args.organization];
        if (args.org_states) toolCriteria.org_states = args.org_states;
        if (args.fiscal_years) toolCriteria.fiscal_years = args.fiscal_years;
        const criteria = buildProjectCriteria(toolCriteria);

        const records = [];
        let total = 0;
        for (let offset = 0; offset < args.max_records; offset += PAGE) {
          const limit = Math.min(PAGE, args.max_records - offset);
          const page = await reporter.searchProjects(
            { criteria, include_fields: [...SUMMARY_INCLUDE_FIELDS], offset, limit, sort_field: 'fiscal_year', sort_order: 'desc' },
            { signal },
          );
          total = page.meta?.total ?? 0;
          records.push(...page.results);
          if (page.results.length < limit || records.length >= total) break;
        }

        const nameCriteria = args.pi_name ? toNameCriteria(args.pi_name) : null;
        const tokens = args.pi_name ? nameTokens(args.pi_name) : null;
        const groups = new Map();

        // Subproject awards are components of their parent award (their amounts
        // sum to the parent's). Process parents first and don't add a
        // subproject's amount when the PI already holds the parent award.
        const ordered = [...records].sort((a, b) => Number(Boolean(a.subproject_id)) - Number(Boolean(b.subproject_id)));
        for (const raw of ordered) {
          for (const pi of raw.principal_investigators || []) {
            const isMatch = args.pi_profile_id ? pi.profile_id === args.pi_profile_id : matchesQuery(pi, tokens, nameCriteria);
            if (!isMatch) continue;
            const key = pi.profile_id ?? `name:${(pi.full_name || '').toLowerCase()}`;
            let g = groups.get(key);
            if (!g) {
              g = {
                profile_id: pi.profile_id ?? null,
                name: (pi.full_name || [pi.first_name, pi.middle_name, pi.last_name].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim(),
                titles: new Set(),
                organizations: new Set(),
                fiscal_years: new Set(),
                core_projects: new Set(),
                contact_pi_on: 0,
                total_award_amount: 0,
                project_count: 0,
                latestByCore: new Map(),
                parentAwards: new Set(),
              };
              groups.set(key, g);
            }
            if (pi.title) g.titles.add(pi.title);
            if (raw.organization?.org_name) g.organizations.add(raw.organization.org_name);
            if (raw.fiscal_year) g.fiscal_years.add(raw.fiscal_year);
            if (raw.core_project_num) g.core_projects.add(raw.core_project_num);
            if (pi.is_contact_pi) g.contact_pi_on += 1;
            const awardKey = `${raw.core_project_num}|${raw.fiscal_year}`;
            if (!raw.subproject_id) {
              g.parentAwards.add(awardKey);
              g.total_award_amount += Number(raw.award_amount) || 0;
            } else if (!g.parentAwards.has(awardKey)) {
              g.total_award_amount += Number(raw.award_amount) || 0;
            }
            g.project_count += 1;
            const coreKey = raw.core_project_num || raw.project_num;
            const prev = g.latestByCore.get(coreKey);
            if (!prev || (raw.fiscal_year ?? 0) > (prev.fiscal_year ?? 0) || (prev.subproject_id && !raw.subproject_id && raw.fiscal_year === prev.fiscal_year)) {
              g.latestByCore.set(coreKey, raw);
            }
          }
        }

        const investigators = [...groups.values()]
          .map((g) => ({
            profile_id: g.profile_id,
            name: g.name,
            titles: [...g.titles],
            organizations: [...g.organizations],
            fiscal_years: [...g.fiscal_years].sort((a, b) => a - b),
            project_count: g.project_count,
            core_projects: [...g.core_projects],
            contact_pi_on: g.contact_pi_on,
            total_award_amount: g.total_award_amount,
            ...(args.include_projects ? { projects: [...g.latestByCore.values()].map(toProjectSummary) } : {}),
          }))
          .sort((a, b) => b.project_count - a.project_count || b.total_award_amount - a.total_award_amount);

        const complete = records.length >= total;
        return toolResult({
          meta: {
            matching_project_records: total,
            scanned_project_records: records.length,
            complete,
            investigators: investigators.length,
            ...(complete
              ? {}
              : {
                  note: `Scanned the ${records.length} most recent of ${total} matching project-year records; counts and totals cover only those. Increase max_records or add filters for complete figures.`,
                }),
          },
          request: criteria,
          investigators,
        });
      } catch (error) {
        return toolErrorResult(error);
      }
    },
  };
}
