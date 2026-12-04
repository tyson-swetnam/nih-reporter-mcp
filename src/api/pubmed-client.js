/**
 * PubMed (NCBI E-utilities) client used to enrich RePORTER publication links.
 *
 * NIH RePORTER's publication search only returns {coreproject, pmid, applid}.
 * Titles, journals, authors, dates and DOIs come from PubMed ESummary.
 *
 * NCBI policy: <= 3 requests/second without an API key, <= 10 with one.
 * Requests identify themselves with `tool=nih-reporter-mcp`. A contact email
 * is only sent if the operator explicitly configures NCBI_EMAIL.
 */
import { HttpClient } from './http.js';
import { TokenBucket } from '../utils/rate-limiter.js';
import { ResponseCache } from '../utils/cache.js';
import { NIHReporterError, ErrorCodes } from '../utils/errors.js';

const BATCH_SIZE = 200;

export class PubMedClient {
  /**
   * @param {object} [options]
   * @param {string} [options.baseURL]
   * @param {string} [options.apiKey]
   * @param {string} [options.email]
   * @param {string} [options.tool]
   * @param {number} [options.timeoutMs]
   * @param {ResponseCache} [options.cache]
   * @param {typeof fetch} [options.fetch]
   * @param {(ms:number)=>Promise<void>} [options.sleep]
   * @param {{acquire: () => Promise<void>}} [options.rateLimiter]
   */
  constructor({
    baseURL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
    apiKey,
    email,
    tool = 'nih-reporter-mcp',
    timeoutMs = 30_000,
    cache = new ResponseCache({ enabled: false }),
    fetch,
    sleep,
    rateLimiter,
  } = {}) {
    this.baseURL = baseURL.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.email = email;
    this.tool = tool;
    this.cache = cache;
    const rps = apiKey ? 9 : 2.5;
    this.http = new HttpClient({
      service: 'NCBI PubMed E-utilities',
      timeoutMs,
      maxRetries: 2,
      rateLimiter: rateLimiter || new TokenBucket(1, rps),
      fetch,
      sleep,
    });
  }

  /**
   * Fetch PubMed summaries for PMIDs.
   *
   * @param {Array<number|string>} pmids
   * @param {{signal?: AbortSignal}} [options]
   * @returns {Promise<Map<string, object>>} pmid -> normalized summary
   */
  async summaries(pmids, { signal } = {}) {
    const unique = [...new Set(pmids.map((p) => String(p)).filter((p) => /^\d+$/.test(p)))];
    const out = new Map();
    const missing = [];
    for (const pmid of unique) {
      const cached = this.cache.get(`pubmed:${pmid}`);
      if (cached) out.set(pmid, cached);
      else missing.push(pmid);
    }

    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      const batch = missing.slice(i, i + BATCH_SIZE);
      const form = new URLSearchParams({ db: 'pubmed', retmode: 'json', tool: this.tool, id: batch.join(',') });
      if (this.apiKey) form.set('api_key', this.apiKey);
      if (this.email) form.set('email', this.email);
      // POST keeps long id lists out of the URL.
      const data = await this.http.request(`${this.baseURL}/esummary.fcgi`, { form, signal });
      // ESummary reports failures with HTTP 200: a top-level `error`
      // (e.g. "Too many UIDs") or `esummaryresult`, or per-uid `error`.
      const result = data?.result;
      if (!result || !Array.isArray(result.uids)) {
        const reason = data?.error || data?.esummaryresult?.join('; ') || 'unexpected response';
        throw new NIHReporterError(ErrorCodes.API_ERROR, `PubMed ESummary failed: ${reason}`, { pmids: batch.length });
      }
      for (const pmid of batch) {
        const doc = result[pmid];
        if (!doc || doc.error) continue;
        const summary = normalizeSummary(doc);
        this.cache.set(`pubmed:${pmid}`, summary);
        out.set(pmid, summary);
      }
    }
    return out;
  }
}

/**
 * Convert an ESummary document into a compact publication record.
 * @param {object} doc
 */
export function normalizeSummary(doc) {
  const ids = Object.fromEntries((doc.articleids || []).map((a) => [a.idtype, a.value]));
  const year = Number.parseInt(String(doc.sortpubdate || doc.pubdate || '').slice(0, 4), 10);
  const doi = ids.doi || (String(doc.elocationid || '').match(/doi:\s*(\S+)/)?.[1] ?? null);
  return {
    title: doc.title || null,
    journal: doc.fulljournalname || doc.source || null,
    journal_abbreviation: doc.source || null,
    pub_date: doc.pubdate || null,
    pub_year: Number.isFinite(year) ? year : null,
    volume: doc.volume || null,
    issue: doc.issue || null,
    pages: doc.pages || null,
    authors: (doc.authors || []).filter((a) => a.authtype === 'Author').map((a) => a.name),
    doi,
    pmcid: ids.pmc || null,
    pub_types: doc.pubtype || [],
    has_abstract: Array.isArray(doc.attributes) ? doc.attributes.includes('Has Abstract') : null,
  };
}
