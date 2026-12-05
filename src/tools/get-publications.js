/**
 * get_publications: publications linked to NIH-funded projects.
 */
import * as z from 'zod';
import { pagination, toolResult } from '../schemas/common.js';
import { getPublicationsOutput } from '../schemas/outputs.js';
import { LIMITS } from '../api/reporter-client.js';
import { findPublications, toCoreProjectNum } from '../api/publications.js';
import { NIHReporterError, ErrorCodes, toolErrorResult } from '../utils/errors.js';

const pmid = z.preprocess(
  (v) => (typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : v),
  z.number({ error: 'PMIDs must be positive integers (e.g. 32995509), not PMCIDs or DOIs' }).int().positive().max(999_999_999),
);

export const getPublicationsInput = z
  .object({
    criteria: z
      .object({
        core_project_nums: z
          .array(
            z
              .string()
              .trim()
              .min(3)
              // RePORTER matches core numbers case-sensitively, and a full number
              // ("5R01GM123456-06") here matches nothing: normalize it to its core.
              .transform((s) => {
                const upper = s.toUpperCase();
                return upper.includes('*') ? upper : (toCoreProjectNum(upper) ?? upper);
              }),
          )
          .min(1)
          .max(1000)
          .optional()
          .describe('Core project numbers, e.g. "R01GM123456" (full numbers are converted). Supports * wildcards ("R01GM1234*", "*GM123456").'),
        project_nums: z
          .array(z.string().trim().min(3))
          .min(1)
          .max(1000)
          .optional()
          .describe('Full project numbers (e.g. "5R01GM123456-06"); converted to core project numbers'),
        appl_ids: z
          .array(z.number().int().positive())
          .min(1)
          .max(100)
          .optional()
          .describe('NIH application IDs; resolved to their core project numbers first'),
        pmids: z.array(pmid).min(1).max(5000).optional().describe('PubMed IDs'),
      })
      .strict()
      .refine((c) => c.core_project_nums || c.project_nums || c.appl_ids || c.pmids, {
        message: 'Provide at least one of core_project_nums, project_nums, appl_ids or pmids',
      })
      .describe(
        'Publication filters. core_project_nums, project_nums and appl_ids are merged into one list of projects (ORed); ' +
          'pmids, if also given, further restricts to those PMIDs (AND). ' +
          'RePORTER cannot search publications by text, year or author: find projects with search_awards first.',
      ),
    pagination: pagination(LIMITS.PUBLICATION_MAX_RESULT_WINDOW, 25).optional(),
    sort_order: z.enum(['desc', 'asc']).default('desc').describe('Order by PMID: "desc" (default) lists the most recent publications first'),
    enrich: z.boolean().default(true).describe('Add title, journal, authors, date, DOI and PMCID from PubMed (default true)'),
    include_citation_metrics: z
      .boolean()
      .default(false)
      .describe('Add NIH iCite metrics: citation count, relative citation ratio (RCR), NIH percentile'),
  })
  .strict();

export function createGetPublicationsTool({ reporter, pubmed, icite }) {
  return {
    name: 'get_publications',
    config: {
      title: 'Get linked publications',
      description:
        'List PubMed publications that acknowledge NIH-funded projects, by core project number, full project number, ' +
        'application ID or PMID. Results are enriched with PubMed metadata (title, journal, authors, date, DOI) and optionally ' +
        'iCite citation metrics. Note: RePORTER cannot search publications by keyword, year or author.',
      inputSchema: getPublicationsInput,
      outputSchema: getPublicationsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    handler: async (args, extra) => {
      try {
        const signal = extra?.signal;
        const { offset = 0, limit = 25 } = args.pagination ?? {};
        const crit = args.criteria;
        const criteria = {};
        const cores = new Set(crit.core_project_nums ?? []);

        for (const num of crit.project_nums ?? []) {
          const core = toCoreProjectNum(num);
          if (!core) {
            throw new NIHReporterError(
              ErrorCodes.INVALID_PARAMS,
              `"${num}" is not a recognizable NIH project number. Use core_project_nums for wildcards or non-standard numbers.`,
              { project_num: num },
            );
          }
          cores.add(core);
        }

        if (crit.appl_ids) {
          const resolved = await reporter.searchProjects(
            {
              criteria: { appl_ids: crit.appl_ids },
              include_fields: ['ApplId', 'CoreProjectNum'],
              offset: 0,
              limit: Math.min(500, crit.appl_ids.length),
            },
            { signal },
          );
          const found = resolved.results.filter((r) => r.core_project_num);
          if (!found.length) {
            throw new NIHReporterError(ErrorCodes.NOT_FOUND, 'None of the appl_ids match an NIH RePORTER project', { appl_ids: crit.appl_ids });
          }
          for (const r of found) cores.add(r.core_project_num);
        }

        if (cores.size) criteria.core_project_nums = [...cores];
        if (crit.pmids) criteria.pmids = [...new Set(crit.pmids)];

        const { meta, publications } = await findPublications(
          { reporter, pubmed, icite },
          {
            criteria,
            offset,
            limit,
            sortOrder: args.sort_order,
            enrich: args.enrich,
            citationMetrics: args.include_citation_metrics,
            signal,
          },
        );
        return toolResult({ meta, request: criteria, publications });
      } catch (error) {
        return toolErrorResult(error);
      }
    },
  };
}
