/**
 * Prompt templates for common NIH RePORTER research workflows.
 */
import * as z from 'zod';

const user = (text) => ({ messages: [{ role: 'user', content: { type: 'text', text } }] });

export function registerPrompts(server) {
  server.registerPrompt(
    'investigator_portfolio',
    {
      title: 'Investigator funding portfolio',
      description: 'Profile an investigator\'s NIH funding history, projects and publications',
      argsSchema: {
        pi_name: z.string().describe('Investigator name, e.g. "Jane Smith"'),
        organization: z.string().optional().describe('Optional organization to disambiguate'),
      },
    },
    ({ pi_name, organization }) =>
      user(
        `Build an NIH funding portfolio for ${pi_name}${organization ? ` at ${organization}` : ''}.\n` +
          '1. Call search_pis to identify the investigator (pick the right profile_id if several people match).\n' +
          '2. Call summarize_awards with criteria.pi_profile_ids and group_by ["fiscal_year", "activity_code", "admin_ic"].\n' +
          '3. Call get_project with include_publications=true for their largest or most recent core projects.\n' +
          'Summarize total funding, funding trajectory over time, main research themes, institutes, and notable publications.',
      ),
  );

  server.registerPrompt(
    'institution_funding_overview',
    {
      title: 'Institution funding overview',
      description: 'Summarize an institution\'s NIH funding for a fiscal year',
      argsSchema: {
        organization: z.string().describe('Organization name as it appears in RePORTER, e.g. "UNIVERSITY OF NEW MEXICO"'),
        fiscal_year: z.string().describe('Fiscal year, e.g. "2024"'),
      },
    },
    ({ organization, fiscal_year }) =>
      user(
        `Give an overview of NIH-funded research at ${organization} in fiscal year ${fiscal_year}.\n` +
          `1. Call summarize_awards with criteria {org_names: ["${organization}"], fiscal_years: [${Number(fiscal_year) || fiscal_year}]} ` +
          'and group_by ["admin_ic", "activity_code", "organization", "contact_pi"]. Check that the matched organization names are the intended ones; ' +
          'use org_names_exact_match if the substring match pulled in other institutions.\n' +
          '2. Call search_awards sorted by award_amount desc to list the largest awards.\n' +
          'Report total funding, the funding institutes, award types, top investigators, and major research areas.',
      ),
  );

  server.registerPrompt(
    'research_topic_landscape',
    {
      title: 'Research topic landscape',
      description: 'Map the NIH funding landscape for a research topic',
      argsSchema: {
        topic: z.string().describe('Research topic, e.g. "wildfire smoke exposure"'),
        fiscal_years: z.string().optional().describe('Comma-separated fiscal years, e.g. "2022,2023,2024"'),
      },
    },
    ({ topic, fiscal_years }) =>
      user(
        `Map the NIH funding landscape for "${topic}"${fiscal_years ? ` in fiscal years ${fiscal_years}` : ''}.\n` +
          '1. Call summarize_awards with criteria.text_search {query: <topic>, operator: "and"} ' +
          '(use a "quoted phrase" for multi-word concepts)' +
          `${fiscal_years ? ` and fiscal_years [${fiscal_years}]` : ''}, group_by ["fiscal_year", "admin_ic", "organization", "activity_code"].\n` +
          '2. Call search_awards with the same criteria to read representative project titles; use detail="full" for a few abstracts.\n' +
          'Describe funding trends, leading institutes and institutions, typical award types, and sub-themes.',
      ),
  );
}
