/**
 * get_project: full detail for one NIH project, with its fiscal-year history,
 * optional subprojects and linked publications.
 */
import * as z from 'zod';
import { toolResult } from '../schemas/common.js';
import { getProjectOutput } from '../schemas/outputs.js';
import { findPublications } from '../api/publications.js';
import { toDate, toProjectDetail, toProjectSummary } from '../api/transformers.js';
import { SUMMARY_INCLUDE_FIELDS } from './search-awards.js';
import { NIHReporterError, ErrorCodes, toolErrorResult } from '../utils/errors.js';

const HISTORY_LIMIT = 100;
const PAGE = 500;
// A subproject's own history must be filtered from ALL subproject rows of the
// core (RePORTER cannot filter by subproject_id), so page through them.
const MAX_SUBPROJECT_HISTORY_ROWS = 5_000;

export const getProjectInput = z
  .object({
    project_number: z
      .string()
      .trim()
      .min(3)
      .refine((s) => !s.includes('*'), 'Wildcards are not allowed here; use search_awards with project_nums')
      .optional()
      .describe('Full project number ("5R01GM123456-06") or core project number ("R01GM123456")'),
    appl_id: z.number().int().positive().optional().describe('NIH application ID (identifies one fiscal-year record)'),
    include_subprojects: z.boolean().default(false).describe('List subprojects of a multi-project award for the same fiscal year'),
    include_publications: z.boolean().default(false).describe('Include publications linked to the core project (PubMed-enriched)'),
    publication_limit: z.number().int().min(1).max(500).default(25).describe('Maximum publications to return (most recent first)'),
  })
  .strict()
  .refine((a) => Boolean(a.project_number) !== Boolean(a.appl_id), { message: 'Provide exactly one of project_number or appl_id' });

const HISTORY_FIELDS = ['ApplId', 'ProjectNum', 'CoreProjectNum', 'SubprojectId', 'FiscalYear', 'AwardAmount', 'BudgetStart', 'BudgetEnd', 'IsActive'];

function toHistoryRow(r) {
  return {
    fiscal_year: r.fiscal_year ?? null,
    project_num: r.project_num ?? null,
    appl_id: r.appl_id ?? null,
    award_amount: r.award_amount ?? null,
    budget_start: toDate(r.budget_start),
    budget_end: toDate(r.budget_end),
    is_active: r.is_active ?? null,
  };
}

const byFiscalYearDesc = (a, b) => (b.fiscal_year ?? 0) - (a.fiscal_year ?? 0) || (b.appl_id ?? 0) - (a.appl_id ?? 0);

export function createGetProjectTool({ reporter, pubmed, icite }) {
  return {
    name: 'get_project',
    config: {
      title: 'Get NIH project details',
      description:
        'Get full details for one NIH project by project number or application ID: abstract, public health relevance, PIs, ' +
        'program officers, organization, costs by institute, study section, terms and spending categories, plus the funding ' +
        'history across fiscal years. Optionally includes subprojects and linked publications. A core project number returns ' +
        'the most recent fiscal year.',
      inputSchema: getProjectInput,
      outputSchema: getProjectOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    handler: async (args, extra) => {
      try {
        const signal = extra?.signal;
        const notes = [];

        // 1. Primary record(s).
        const primaryCriteria = args.appl_id ? { appl_ids: [args.appl_id] } : { project_nums: [args.project_number], exclude_subprojects: true };
        let primary = await reporter.searchProjects(
          { criteria: primaryCriteria, offset: 0, limit: HISTORY_LIMIT, sort_field: 'fiscal_year', sort_order: 'desc' },
          { signal },
        );
        if (!primary.results.length && args.project_number) {
          // The number may only identify subprojects.
          primary = await reporter.searchProjects(
            { criteria: { project_nums: [args.project_number] }, offset: 0, limit: HISTORY_LIMIT, sort_field: 'fiscal_year', sort_order: 'desc' },
            { signal },
          );
        }
        if (!primary.results.length) {
          throw new NIHReporterError(
            ErrorCodes.NOT_FOUND,
            `No NIH RePORTER project found for ${args.appl_id ? `appl_id ${args.appl_id}` : `project number "${args.project_number}"`}`,
            args.appl_id ? { appl_id: args.appl_id } : { project_number: args.project_number },
          );
        }
        const records = [...primary.results].sort(byFiscalYearDesc);
        const raw = records[0];
        const project = toProjectDetail(raw);
        const core = raw.core_project_num;

        // 2. Fiscal-year history for the core project (same subproject, if any).
        let historyRecords = records;
        const queriedByCore = args.project_number && core && args.project_number.trim().toUpperCase() === core.toUpperCase();
        if (core && !queriedByCore) {
          if (raw.subproject_id) {
            historyRecords = [];
            let total = 0;
            for (let offset = 0; offset < MAX_SUBPROJECT_HISTORY_ROWS; offset += PAGE) {
              const page = await reporter.searchProjects(
                {
                  criteria: { project_nums: [core], sub_project_only: true },
                  include_fields: HISTORY_FIELDS,
                  offset,
                  limit: PAGE,
                  sort_field: 'fiscal_year',
                  sort_order: 'desc',
                },
                { signal },
              );
              total = page.meta?.total ?? 0;
              historyRecords.push(...page.results);
              if (page.results.length < PAGE || historyRecords.length >= total) break;
            }
            if (historyRecords.length < total) {
              notes.push(
                `Subproject history covers the ${historyRecords.length} most recent of ${total} subproject records of ${core}; older fiscal years may be missing.`,
              );
            }
          } else {
            const history = await reporter.searchProjects(
              {
                criteria: { project_nums: [core], exclude_subprojects: true },
                include_fields: HISTORY_FIELDS,
                offset: 0,
                limit: PAGE,
                sort_field: 'fiscal_year',
                sort_order: 'desc',
              },
              { signal },
            );
            historyRecords = history.results;
            if (history.meta?.total > PAGE) notes.push(`Fiscal-year history truncated to the ${PAGE} most recent records.`);
          }
        }
        const fiscal_year_history = historyRecords
          .filter((r) => (r.subproject_id ?? null) === (raw.subproject_id ?? null) && (!core || r.core_project_num === core))
          .sort(byFiscalYearDesc)
          .map(toHistoryRow);
        if (records.length > 1 && !args.appl_id) {
          notes.push(`"${args.project_number}" matched ${records.length} fiscal-year records; showing the most recent (FY ${raw.fiscal_year}).`);
        }

        const result = { project, fiscal_year_history, notes };

        // 3. Subprojects.
        if (args.include_subprojects) {
          if (raw.subproject_id) {
            notes.push('This record is itself a subproject; include_subprojects was ignored.');
          } else if (core) {
            const subs = await reporter.searchProjects(
              {
                criteria: { project_nums: [core], fiscal_years: [raw.fiscal_year], sub_project_only: true },
                include_fields: [...SUMMARY_INCLUDE_FIELDS],
                offset: 0,
                limit: 500,
                sort_field: 'subproject_id',
                sort_order: 'asc',
              },
              { signal },
            );
            result.subprojects = { count: subs.meta?.total ?? subs.results.length, items: subs.results.map(toProjectSummary) };
          }
        }

        // 4. Publications.
        if (args.include_publications) {
          if (!core) {
            notes.push('Publications unavailable: this record has no core project number.');
          } else {
            const { meta, publications } = await findPublications(
              { reporter, pubmed, icite },
              { criteria: { core_project_nums: [core] }, offset: 0, limit: args.publication_limit, signal },
            );
            result.publications = {
              total: meta.total,
              returned: publications.length,
              items: publications,
              ...(meta.enrichment_error ? { note: meta.enrichment_error } : {}),
            };
            if (meta.has_more) notes.push(`Showing ${publications.length} of ${meta.total} publication links; use get_publications to page through all.`);
          }
        }

        return toolResult(result);
      } catch (error) {
        return toolErrorResult(error);
      }
    },
  };
}
