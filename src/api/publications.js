/**
 * Publication lookup: RePORTER link rows -> PubMed metadata -> iCite metrics.
 *
 * RePORTER's /v2/publications/search returns only link rows
 * {coreproject, pmid, applid}; one PMID funded by N projects appears as N
 * rows. Rows on the requested page are merged by PMID and then enriched.
 */
import { LIMITS } from './reporter-client.js';
import { toPageMeta } from './transformers.js';

/**
 * @param {object} deps
 * @param {import('./reporter-client.js').ReporterClient} deps.reporter
 * @param {import('./pubmed-client.js').PubMedClient} [deps.pubmed]
 * @param {import('./icite-client.js').ICiteClient} [deps.icite]
 * @param {object} params
 * @param {{pmids?: number[], core_project_nums?: string[]}} params.criteria - RePORTER publication criteria
 * @param {number} params.offset
 * @param {number} params.limit
 * @param {'asc'|'desc'} [params.sortOrder='desc']
 * @param {boolean} [params.enrich=true]
 * @param {boolean} [params.citationMetrics=false]
 * @param {AbortSignal} [params.signal]
 */
export async function findPublications({ reporter, pubmed, icite }, { criteria, offset, limit, sortOrder = 'desc', enrich = true, citationMetrics = false, signal }) {
  // Sorting by pmid gives stable pagination (ties on the default
  // "coreproject" sort are returned in nondeterministic order).
  const body = { criteria, offset, limit, sort_field: 'pmid', sort_order: sortOrder };
  const response = await reporter.searchPublications(body, { signal });

  const byPmid = new Map();
  const addRow = (row) => {
    const pmid = Number(row.pmid);
    if (!Number.isInteger(pmid)) return;
    let pub = byPmid.get(pmid);
    if (!pub) {
      pub = { pmid, core_project_nums: [], appl_ids: [], pubmed_url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` };
      byPmid.set(pmid, pub);
    }
    if (row.coreproject && !pub.core_project_nums.includes(row.coreproject)) pub.core_project_nums.push(row.coreproject);
    if (Number.isInteger(row.applid) && !pub.appl_ids.includes(row.applid)) pub.appl_ids.push(row.applid);
  };
  response.results.forEach(addRow);

  // Pages are cut by link row, so the first / last PMID on a page may have
  // more link rows on the neighbouring page. Fetch those PMIDs' rows (same
  // criteria, so the AND with pmids still holds) to report complete links.
  const rows = response.results.filter((r) => Number.isInteger(Number(r.pmid)));
  const total = Number.isFinite(response.meta?.total) ? response.meta.total : 0;
  const boundary = new Set();
  if (rows.length && offset > 0) boundary.add(Number(rows[0].pmid));
  if (rows.length === limit && offset + limit < total) boundary.add(Number(rows.at(-1).pmid));
  if (boundary.size) {
    const extra = await reporter.searchPublications(
      { criteria: { ...criteria, pmids: [...boundary] }, offset: 0, limit: 500, sort_field: 'pmid', sort_order: sortOrder },
      { signal },
    );
    extra.results.forEach(addRow);
  }
  const publications = [...byPmid.values()];

  const meta = {
    ...toPageMeta(response.meta, { offset, limit, returned: response.results.length, maxWindow: LIMITS.PUBLICATION_MAX_RESULT_WINDOW }),
    unique_pmids_in_page: publications.length,
    enriched: false,
  };

  const pmids = publications.map((p) => p.pmid);
  const errors = [];
  if (enrich && pubmed && pmids.length) {
    try {
      const summaries = await pubmed.summaries(pmids, { signal });
      for (const pub of publications) Object.assign(pub, summaries.get(String(pub.pmid)) ?? { title: null });
      meta.enriched = true;
    } catch (error) {
      errors.push(`PubMed metadata unavailable: ${error.message}`);
    }
  }
  if (citationMetrics && icite && pmids.length) {
    try {
      const metrics = await icite.metrics(pmids, { signal });
      for (const pub of publications) pub.citation_metrics = metrics.get(String(pub.pmid)) ?? null;
    } catch (error) {
      errors.push(`iCite citation metrics unavailable: ${error.message}`);
    }
  }
  if (errors.length) meta.enrichment_error = errors.join(' | ');

  return { meta, publications };
}

/**
 * Convert a full project number ("5R01GM123456-06", "R01GM123456-06A1S1") to
 * its core number ("R01GM123456"). Core numbers pass through unchanged.
 * Returns null when the input doesn't look like an NIH grant number.
 */
export function toCoreProjectNum(projectNum) {
  const s = String(projectNum).trim().toUpperCase();
  const match = s.match(/^\d?([A-Z][A-Z0-9]{2}[A-Z]{2}\d{6})(?:-.*)?$/);
  return match ? match[1] : null;
}
