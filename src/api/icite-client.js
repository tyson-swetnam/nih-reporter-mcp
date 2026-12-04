/**
 * NIH iCite client: citation metrics for PubMed IDs.
 *
 * Safety notes (verified live):
 *   - An unparseable / missing `pmids` parameter makes iCite return the first
 *     1000 PMIDs in its database with HTTP 200, so input is validated and the
 *     response is post-filtered to the requested PMIDs.
 *   - URLs above ~4 KB fail (HTTP 413) and POST is not supported, so requests
 *     are chunked to <= 300 PMIDs.
 */
import { HttpClient } from './http.js';
import { TokenBucket } from '../utils/rate-limiter.js';
import { ResponseCache } from '../utils/cache.js';

const BATCH_SIZE = 300;
const FIELDS = 'pmid,year,citation_count,relative_citation_ratio,nih_percentile,expected_citations_per_year,is_research_article,is_clinical';

export class ICiteClient {
  constructor({
    baseURL = 'https://icite.od.nih.gov/api',
    timeoutMs = 30_000,
    cache = new ResponseCache({ enabled: false }),
    fetch,
    sleep,
    rateLimiter,
  } = {}) {
    this.baseURL = baseURL.replace(/\/+$/, '');
    this.cache = cache;
    this.http = new HttpClient({
      service: 'NIH iCite API',
      timeoutMs,
      maxRetries: 2,
      rateLimiter: rateLimiter || new TokenBucket(1, 2),
      fetch,
      sleep,
    });
  }

  /**
   * @param {Array<number|string>} pmids
   * @param {{signal?: AbortSignal}} [options]
   * @returns {Promise<Map<string, object>>} pmid -> metrics
   */
  async metrics(pmids, { signal } = {}) {
    const unique = [...new Set(pmids.map(String).filter((p) => /^\d{1,9}$/.test(p) && Number(p) > 0))];
    const out = new Map();
    const missing = [];
    for (const pmid of unique) {
      const cached = this.cache.get(`icite:${pmid}`);
      if (cached) out.set(pmid, cached);
      else missing.push(pmid);
    }
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      const batch = missing.slice(i, i + BATCH_SIZE);
      const wanted = new Set(batch);
      const url = `${this.baseURL}/pubs?pmids=${batch.join(',')}&fl=${FIELDS}`;
      const data = await this.http.request(url, { signal });
      for (const row of data?.data || []) {
        const pmid = String(row.pmid);
        if (!wanted.has(pmid)) continue; // guard against iCite's default result set
        const metrics = {
          citation_count: row.citation_count ?? null,
          relative_citation_ratio: row.relative_citation_ratio ?? null,
          nih_percentile: row.nih_percentile ?? null,
          expected_citations_per_year: row.expected_citations_per_year ?? null,
          is_research_article: toBool(row.is_research_article),
          is_clinical: toBool(row.is_clinical),
        };
        this.cache.set(`icite:${pmid}`, metrics);
        out.set(pmid, metrics);
      }
    }
    return out;
  }
}

function toBool(v) {
  if (v === true || v === 'Yes' || v === 'yes') return true;
  if (v === false || v === 'No' || v === 'no') return false;
  return null;
}
