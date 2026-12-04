/**
 * Multi-page project scans.
 *
 * Pages are ordered by `appl_id` (unique, roughly newest first when
 * descending). Sorting on a non-unique key such as fiscal_year leaves tens of
 * thousands of ties whose order can change between requests, so consecutive
 * offset pages could overlap or skip records. Records are also de-duplicated
 * by appl_id as a safety net.
 */
const PAGE = 500;

/**
 * @param {import('./reporter-client.js').ReporterClient} reporter
 * @param {object} params
 * @param {object} params.criteria - RePORTER criteria
 * @param {string[]} [params.includeFields]
 * @param {number} params.maxRecords - Stop after this many records
 * @param {AbortSignal} [params.signal]
 * @param {(progress: {fetched: number, total: number}) => Promise<void>|void} [params.onPage]
 * @returns {Promise<{records: object[], total: number, requests: number, duplicates: number}>}
 */
export async function scanProjects(reporter, { criteria, includeFields, maxRecords, signal, onPage }) {
  const seen = new Set();
  const records = [];
  let total = 0;
  let requests = 0;
  let duplicates = 0;
  for (let offset = 0; offset < maxRecords; offset += PAGE) {
    const limit = Math.min(PAGE, maxRecords - offset);
    const body = { criteria, offset, limit, sort_field: 'appl_id', sort_order: 'desc' };
    if (includeFields) body.include_fields = includeFields;
    const page = await reporter.searchProjects(body, { signal });
    requests += 1;
    total = Number.isFinite(page.meta?.total) ? page.meta.total : total;
    for (const r of page.results) {
      const key = r.appl_id ?? `${r.project_num}|${r.subproject_id}|${r.fiscal_year}`;
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      records.push(r);
    }
    if (onPage) await onPage({ fetched: records.length, total });
    if (page.results.length < limit || offset + limit >= total) break;
  }
  return { records, total, requests, duplicates };
}
