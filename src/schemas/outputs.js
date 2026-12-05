/**
 * Output schemas (MCP `outputSchema`) for every tool. The SDK validates each
 * successful result's `structuredContent` against these.
 */
import * as z from 'zod';
import { pageMetaOutput } from './common.js';

const str = z.string().nullable();
const int = z.number().int().nullable();
const num = z.number().nullable();

export const projectSummaryOutput = z.looseObject({
  appl_id: int,
  project_num: str,
  core_project_num: str,
  subproject_id: str,
  title: str,
  fiscal_year: int,
  award_amount: num,
  activity_code: str,
  agency_ic_admin: str,
  contact_pi: str,
  pi_names: z.array(z.string()),
  organization: str,
  org_city: str,
  org_state: str,
  org_country: str,
  project_start_date: str,
  project_end_date: str,
  is_active: z.boolean().nullable(),
  reporter_url: str,
});

export const searchAwardsOutput = z.object({
  meta: pageMetaOutput.extend({
    sort: z.string().nullable(),
    sorted_by_relevance: z.boolean(),
    reporter_search_url: str,
  }),
  request: z.record(z.string(), z.unknown()).describe('The exact criteria sent to the NIH RePORTER API'),
  results: z.array(projectSummaryOutput),
});

export const getProjectOutput = z.object({
  project: projectSummaryOutput,
  fiscal_year_history: z.array(
    z.object({
      fiscal_year: int,
      project_num: str,
      appl_id: int,
      award_amount: num,
      budget_start: str,
      budget_end: str,
      is_active: z.boolean().nullable(),
    }),
  ),
  subprojects: z
    .object({
      count: z.number().int(),
      items: z.array(projectSummaryOutput),
    })
    .optional(),
  publications: z
    .object({
      total: z.number().int(),
      returned: z.number().int(),
      items: z.array(z.looseObject({ pmid: z.number().int() })),
      note: z.string().optional(),
    })
    .optional(),
  notes: z.array(z.string()),
});

export const investigatorOutput = z.object({
  profile_id: int,
  name: z.string(),
  titles: z.array(z.string()),
  organizations: z.array(z.string()),
  fiscal_years: z.array(z.number().int()),
  project_count: z.number().int(),
  core_projects: z.array(z.string()),
  contact_pi_on: z.number().int(),
  total_award_amount: z.number(),
  projects: z.array(projectSummaryOutput).optional(),
});

export const searchPIsOutput = z.object({
  meta: z.object({
    matching_project_records: z.number().int(),
    scanned_project_records: z.number().int(),
    complete: z.boolean(),
    investigators: z.number().int(),
    note: z.string().optional(),
  }),
  request: z.record(z.string(), z.unknown()),
  investigators: z.array(investigatorOutput),
});

export const publicationOutput = z.looseObject({
  pmid: z.number().int(),
  core_project_nums: z.array(z.string()),
  appl_ids: z.array(z.number().int()),
  pubmed_url: z.string(),
});

export const getPublicationsOutput = z.object({
  meta: pageMetaOutput.extend({
    unique_pmids_in_page: z.number().int(),
    enriched: z.boolean(),
    enrichment_error: z.string().optional(),
  }),
  request: z.record(z.string(), z.unknown()),
  publications: z.array(publicationOutput),
});

const groupOutput = z.object({
  key: z.string(),
  label: z.string().nullable(),
  project_count: z.number().int(),
  total_award_amount: z.number(),
  share_of_funding: z.number(),
});

export const summarizeAwardsOutput = z.object({
  meta: z.object({
    matching_records: z.number().int(),
    analyzed_records: z.number().int(),
    complete: z.boolean(),
    requests_made: z.number().int(),
    note: z.string().optional(),
  }),
  request: z.record(z.string(), z.unknown()),
  totals: z.object({
    project_records: z.number().int(),
    unique_core_projects: z.number().int(),
    unique_organizations: z.number().int(),
    unique_pis: z.number().int(),
    total_award_amount: z.number(),
    mean_award_amount: z.number().nullable(),
    median_award_amount: z.number().nullable(),
    records_without_amount: z.number().int(),
  }),
  groups: z.record(z.string(), z.array(groupOutput)),
});
