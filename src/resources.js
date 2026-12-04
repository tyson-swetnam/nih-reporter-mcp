/**
 * Static reference resources: how to search effectively and the code lists
 * accepted by the search filters.
 */
import { AWARD_TYPES, COVID_RESPONSE, FUNDING_MECHANISMS, PROJECT_SORT_FIELDS } from './schemas/criteria.js';

export const SEARCH_GUIDE = `# NIH RePORTER search guide

Data source: NIH RePORTER API v2 (https://api.reporter.nih.gov). Records cover NIH, AHRQ, CDC, FDA, HRSA, SAMHSA, ACF and VA
funded projects from FY1985 onward and are refreshed weekly.

## Key concepts
- One project record = one **fiscal year** of a grant. "5R01GM123456-06" is a full project number; "R01GM123456" is the
  **core project number** shared by all years. Use get_project to see the year-by-year history.
- Multi-project awards (P01, P30, U54, ...) have **subprojects** whose award amounts add up to the parent award.
  Use exclude_subprojects for funding totals (summarize_awards does this automatically).
- Publications are linked to **core** project numbers; RePORTER cannot search publications by keyword or year.

## Matching rules (verified against the live API)
| Filter | Matching |
|---|---|
| text_search | Whole words, no stemming/wildcards. "and" (default) requires all words, "or" any word, "advanced" supports AND/OR/NOT/parentheses. "Quoted phrases" work in every mode. |
| pi_names / po_names | Each word is a case-insensitive substring ("Abbo" matches "Abbott" and "Benhabbour"). "Last, First" is converted to first + last name. |
| org_names | Every word must appear in the name, case-insensitive, any order ("NEW MEXICO HEALTH" also matches "NEW MEXICO STATE DEPARTMENT OF HEALTH"). org_names_exact_match is exact (case-insensitive). |
| org_cities | Case-insensitive prefix. |
| org_states | 2-letter codes. cong_dists like "NM-01". |
| agencies | Administering IC by default ("NCI", "NIMH", "OD"); agency_match="funding" matches any funding IC. Use "ALLCDC" for all of CDC. |
| activity_codes | Exactly 3 characters ("R01"). |
| project_nums | Full or core numbers, trailing * wildcard ("R01GM1234*"). |
| opportunity_numbers | Substring ("RFA-MH-18"). |
| include_active_projects | Adds currently active projects from other years: with fiscal_years it widens the results. |
| date ranges | Inclusive on both ends; either end may be omitted. |

## Limits
- Max 500 records per page; only the first 15,000 project matches (10,000 publication links) can be paged.
  Narrow the criteria (e.g. split by fiscal year) to reach more.
- NIH asks for at most 1 request per second; this server enforces that and caches responses for an hour.
`;

export function codesReference() {
  return {
    funding_mechanism: FUNDING_MECHANISMS,
    award_types: AWARD_TYPES,
    covid_response: COVID_RESPONSE,
    sort_fields: Object.keys(PROJECT_SORT_FIELDS),
    agencies_examples: {
      NIH: 'All NIH',
      NCI: 'National Cancer Institute',
      NHLBI: 'National Heart, Lung, and Blood Institute',
      NIAID: 'National Institute of Allergy and Infectious Diseases',
      NIGMS: 'National Institute of General Medical Sciences',
      NIMH: 'National Institute of Mental Health',
      NINDS: 'National Institute of Neurological Disorders and Stroke',
      NIA: 'National Institute on Aging',
      NIDDK: 'National Institute of Diabetes and Digestive and Kidney Diseases',
      NICHD: 'Eunice Kennedy Shriver National Institute of Child Health and Human Development',
      NIEHS: 'National Institute of Environmental Health Sciences',
      NIDA: 'National Institute on Drug Abuse',
      NIAAA: 'National Institute on Alcohol Abuse and Alcoholism',
      NEI: 'National Eye Institute',
      NIDCR: 'National Institute of Dental and Craniofacial Research',
      NHGRI: 'National Human Genome Research Institute',
      NIBIB: 'National Institute of Biomedical Imaging and Bioengineering',
      NIMHD: 'National Institute on Minority Health and Health Disparities',
      NLM: 'National Library of Medicine',
      OD: 'NIH Office of the Director',
      AHRQ: 'Agency for Healthcare Research and Quality',
      ALLCDC: 'All Centers for Disease Control and Prevention',
      NIOSH: 'National Institute for Occupational Safety and Health (CDC)',
      FDA: 'Food and Drug Administration',
      HRSA: 'Health Resources and Services Administration',
      SAMHSA: 'Substance Abuse and Mental Health Services Administration',
      ACF: 'Administration for Children and Families',
      VA: 'Department of Veterans Affairs',
    },
    common_activity_codes: {
      R01: 'Research project (the standard investigator-initiated grant)',
      R03: 'Small research grant',
      R21: 'Exploratory/developmental research',
      R35: 'Outstanding investigator award',
      R43: 'SBIR phase I',
      R44: 'SBIR phase II',
      U01: 'Research project cooperative agreement',
      U54: 'Specialized center cooperative agreement',
      P01: 'Research program project',
      P30: 'Center core grant',
      P50: 'Specialized center',
      K99: 'Pathway to independence (mentored phase)',
      R00: 'Pathway to independence (independent phase)',
      K01: 'Mentored research scientist development award',
      K08: 'Mentored clinical scientist development award',
      K23: 'Mentored patient-oriented research career development award',
      F31: 'Predoctoral individual NRSA fellowship',
      F32: 'Postdoctoral individual NRSA fellowship',
      T32: 'Institutional NRSA training grant',
    },
  };
}

export function registerResources(server) {
  server.registerResource(
    'search-guide',
    'nih-reporter://guide/search',
    {
      title: 'NIH RePORTER search guide',
      description: 'How NIH RePORTER filters match, key concepts (fiscal-year records, core numbers, subprojects) and limits',
      mimeType: 'text/markdown',
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: SEARCH_GUIDE }] }),
  );

  server.registerResource(
    'reference-codes',
    'nih-reporter://reference/codes',
    {
      title: 'NIH RePORTER code lists',
      description: 'Valid funding mechanism, award type, COVID response and sort codes plus common agency and activity codes',
      mimeType: 'application/json',
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(codesReference(), null, 2) }] }),
  );
}
