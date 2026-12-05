/**
 * search_awards: search NIH RePORTER projects (awards / grants).
 */
import * as z from 'zod';
import { pagination, toolResult } from '../schemas/common.js';
import { buildProjectCriteria, projectCriteriaSchema, projectSortSchema, PROJECT_SORT_FIELDS } from '../schemas/criteria.js';
import { searchAwardsOutput } from '../schemas/outputs.js';
import { LIMITS } from '../api/reporter-client.js';
import { toPageMeta, toProjectDetail, toProjectSummary } from '../api/transformers.js';
import { toolErrorResult } from '../utils/errors.js';

/** RePORTER include_fields needed to build a project summary (keeps responses small). */
export const SUMMARY_INCLUDE_FIELDS = Object.freeze([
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
]);

export const searchAwardsInput = z
  .object({
    criteria: projectCriteriaSchema.describe('Search filters; all provided filters are combined with AND'),
    pagination: pagination(LIMITS.PROJECT_MAX_RESULT_WINDOW, 25).optional(),
    sort: projectSortSchema.optional(),
    detail: z
      .enum(['summary', 'full'])
      .default('summary')
      .describe('"summary" (default): compact records. "full": adds abstract, all PIs, program officers, costs, terms, study section, etc.'),
  })
  .strict();

/** Build the reporter search page URL (meta.properties.URL from the API is malformed). */
export function reporterSearchUrl(searchId) {
  return searchId ? `https://reporter.nih.gov/search/${searchId}/projects` : null;
}

export function createSearchAwardsTool({ reporter }) {
  return {
    name: 'search_awards',
    config: {
      title: 'Search NIH awards',
      description:
        'Search NIH RePORTER for federally funded research projects (NIH, AHRQ, CDC, FDA, VA, ...). Filter by text, ' +
        'investigator, organization, location, fiscal year, agency/institute, activity code, mechanism, dates, amount and more. ' +
        'Each result is one project-year (fiscal year record). Text searches are relevance-ranked; otherwise results default to newest ' +
        'application first. Returns compact summaries by default; use detail="full" for abstracts. ' +
        'Paginate with pagination.offset/limit (max 500 per page, first 15,000 matches). For aggregate statistics use summarize_awards.',
      inputSchema: searchAwardsInput,
      outputSchema: searchAwardsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    handler: async (args, extra) => {
      try {
        const { offset = 0, limit = 25 } = args.pagination ?? {};
        const criteria = buildProjectCriteria(args.criteria);
        const body = { criteria, offset, limit };
        let sortLabel = null;
        if (args.sort) {
          body.sort_field = PROJECT_SORT_FIELDS[args.sort.field];
          body.sort_order = args.sort.order;
          sortLabel = `${args.sort.field} ${args.sort.order}`;
        } else if (!args.criteria.text_search) {
          // Without a sort, RePORTER's order is unspecified and can change
          // between requests, so offset pages could overlap or skip records.
          // appl_id is unique: newest applications first, stable paging.
          body.sort_field = 'appl_id';
          body.sort_order = 'desc';
          sortLabel = 'appl_id desc (default)';
        }
        if (args.detail !== 'full') body.include_fields = [...SUMMARY_INCLUDE_FIELDS];

        const response = await reporter.searchProjects(body, { signal: extra?.signal });
        const transform = args.detail === 'full' ? toProjectDetail : toProjectSummary;
        const results = response.results.map(transform).filter(Boolean);

        return toolResult({
          meta: {
            ...toPageMeta(response.meta, {
              offset,
              limit,
              returned: results.length,
              maxWindow: LIMITS.PROJECT_MAX_RESULT_WINDOW,
            }),
            sort: sortLabel,
            sorted_by_relevance: Boolean(response.meta?.sorted_by_relevance) && !body.sort_field,
            reporter_search_url: reporterSearchUrl(response.meta?.search_id),
          },
          request: criteria,
          results,
        });
      } catch (error) {
        return toolErrorResult(error);
      }
    },
  };
}
