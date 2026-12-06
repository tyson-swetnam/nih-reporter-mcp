---
type: Research Report
title: "NIH RePORTER v2 research report: publications, official docs, NCBI and iCite enrichment"
description: "Evidence from live probes of the RePORTER publications endpoint, a comparison of the official docs with live behavior, and PubMed and iCite enrichment findings."
resource: https://api.reporter.nih.gov/v2/publications/search
tags: [research, reporter, publications, pubmed, icite, evidence]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:18:41Z" }
sources:
  - id: publications-endpoint
    resource: https://api.reporter.nih.gov/v2/publications/search
    title: "Live NIH RePORTER /v2/publications/search endpoint"
  - id: reporter-docs
    resource: https://api.reporter.nih.gov/
    title: "NIH RePORTER API home page and help"
  - id: swagger
    resource: /research/reporter-v2-swagger.json
    title: "RePORTER v2 OpenAPI spec, as fetched"
---

Probes were made 2026-12-04 with at least 1.5 s between requests.[^publications-endpoint] Raw captures were temporary and are not kept; the OpenAPI spec is saved at `docs/research/reporter-v2-swagger.json`.[^swagger]

Unless stated otherwise, every request was a POST to https://api.reporter.nih.gov/v2/publications/search with Content-Type: application/json.

## A. /v2/publications/search

### A1. Response shape (verified)
{"meta":{"search_id":null,"total":<int64>,"offset":N,"limit":N,"sort_field":"coreproject","sort_order":"desc","sorted_by_relevance":false,"properties":{}},"results":[{"coreproject":"R01GM123456","pmid":32995509,"applid":9988475}]}
- Each result is a link row (core project, PMID, latest appl_id). There are no titles, authors or years.
- A PMID funded by N projects appears as N rows.
- Unlike project search, `search_id` is null and `properties` is empty, so there is no RePORTER URL.
- The default sort is coreproject desc. The default limit is 50: `{"criteria":{"core_project_nums":["R01GM123456"]}}` returned meta.limit 50.
- Empty criteria `{"criteria":{},"limit":2}` returns total 8,387,406, i.e. the whole database.
- Leaving out `criteria` entirely (`{"limit":1}`) gives HTTP 400 `["The Criteria field is required."]`.
- GET on the endpoint gives 405.

### A2. Criteria that are honored
- **pmids**
  - Ints and numeric strings both work. `{"pmids":[32995509]}` and `{"pmids":["32995509"]}` each returned total 1: {coreproject R01GM123456, pmid 32995509, applid 9988475}.
  - A non-numeric string fails: `{"pmids":["abc"]}` gives 400 "Could not convert string to integer: abc...".
  - It returns every link row for the PMID: `{"pmids":[22642909]}` gave total 9, covering U54AI065357, R56AI089458, R01GM123456 and others.
  - Multiple values are ORed: `[32995509,22642909]` gave 10 (1+9). Five R01GM123456 PMIDs gave 24 rows.
  - Large lists are accepted. 1,000 pmids (range 32995000..32995999) gave 200 with total 400. 5,000 pmids gave 200 with total 1473.
- **core_project_nums**
  - It is a true row filter. `{"core_project_nums":["R01GM123456"]}` gave total 17. With limit 100, all 17 rows have coreproject R01GM123456 and applid 9988475, with 17 unique PMIDs.
  - Multiple values are ORed: `["R01GM123456","U54AI065357"]` gave 293 (17+276).
  - 1,000 values (R01GM123456 plus 999 synthetic ones) gave 200 with total 2245.
  - It is case-sensitive: `["r01gm123456"]` gave 0. Project search `project_nums` is NOT case-sensitive (see B).
  - A full project number fails: `["5R01GM123456-06"]` gave 0. A serial number alone fails: `["GM123456"]` gave 0. No implicit prefix match: `["R01GM12345"]` gave 0.
  - Wildcards work, as the docs say:
    - Prefix: `["R01GM1234*"]` gave 160. A record-level fetch of 160 rows found only R01GM123455, R01GM123456, R01GM123462, R01GM123482 and R01GM123489.
    - Leading: `["*GM123456"]` gave 17.
    - Contains: `["*GM12345*"]` gave 162.
    - `["R01GM123456*"]` gave 17.
- **appl_ids** is honored, but it is NOT a row filter (verified, important):
  - `{"appl_ids":[9988475]}` gave total 61 rows but only 17 unique PMIDs. Only 17 rows have applid 9988475. The other 44 belong to other projects that link to the same PMIDs (U54AI065357/8465788, P41GM103393/9948945, S10OD010731/8247428, ...). In effect it means "rows for PMIDs linked to this appl_id".
  - Combining it with another criterion confirms this. `{"appl_ids":[8465788],"core_project_nums":["R01GM123456"]}` gave 1 row, {R01GM123456, 22642909, applid 9988475}: the appl_id picks the PMIDs, and core_project_nums filters the rows.
  - It only matches the LATEST appl_id of a core project. The docs call the response field "Latest Application ID".
    - R01GM123456 has appl_ids 9988475 (FY2020, -06), 9756416 (FY2019), 9533645 (FY2018), 9346108, 9675528 and 9162430.
    - `{"appl_ids":[9756416]}` gave 0. `{"appl_ids":[9533645]}` gave 0.
  - Recommendation: never pass appl_ids to the publications endpoint. Resolve appl_id to core_project_num through projects search (include_fields CoreProjectNum), then query core_project_nums. If appl_ids must be used, post-filter rows on applid.
- **Combining criteria is AND**
  - `{"core_project_nums":["R01GM123456"],"pmids":[17664324]}` gave 0. PMID 17664324 belongs to U54AI065357.
  - `{"core_project_nums":["R01GM123456"],"pmids":[32995509]}` gave 1.

### A3. Criteria that are silently ignored
Each of these returned total 8,387,406, the same as empty criteria:
- `search_text: "CRISPR"`
- `pub_years: [2020]`
- `years: [2020]`
- `fiscal_years: [2020]`
- `pi_names: [{"last_name":"Smith"}]`
- `project_nums: ["5R01GM123456-06"]`
- empty arrays: `{"pmids":[]}` and `{"core_project_nums":[]}`

`include_fields` is also ignored: `["Pmid"]` and `["pmid"]` both still return all three keys. The endpoint has no text, year or PI search. Client-side validation must reject empty arrays and unknown keys, or a call will return all 8.4M rows.

### A4. Sorting (verified with limit 500 over the 293-row two-project set)
- **Work:**
  - `pmid` / `PMID` / `pmids` (the swagger example name). `pmid asc` is strictly ascending, 16118384 to 42274559. `pmids desc` is strictly descending.
  - `coreproject` (the default) and `core_project_nums`. Asc puts R01GM123456 before U54AI065357.
- **Accepted but does not sort:** `appl_ids` (a swagger example name). It returns 200, but neither asc nor desc ordering holds on applid.
- **HTTP 500** ("An unexpected error occurred..."): `applid`, `applId`, `appl_id`, `core_project_num`, `pub_year`, `bogus`.
- `sort_order` accepts asc, ASC and desc. `"bogus"` is accepted, echoed in meta, and behaves as asc.
- Ties are NOT deterministic. Within one core project the order of rows varies between calls: with sort_order asc the order was 35915983, 29556064, 37953319; with core_project_nums asc it was 35915983, 37953319. Empty-criteria page 1 also varied in its second record (pmid 38495618 vs 40165182). Use sort_field "pmid" for stable pagination. PMIDs repeat across rows, but far less often than core projects.

### A5. Pagination
- limit 500 works. limit 501 gives 400 "System doesn't support limit value greater than 500. Please reduce your limit value."
- limit 0 gives 200 with total and no results. It is a cheap count-only call.
- offset 9999 works. offset 10000, 14999 and 15000 give 400 "Requested limit exceeded. Maximum offset is 9,999."
- The window is hard-capped at 10,000 rows: `{"criteria":{},"offset":9600,"limit":500}` returned only 400 results. So offset+limit is capped at 10,000, and larger sets must be split into several queries, for example by core project or by PMID ranges.
- offset -1 gives HTTP 500, not 400.
- offset greater than total gives 200 with empty results: `{"core_project_nums":["R01GM123456"],"offset":20,"limit":5}` returned total 17, 0 results.
- The documented 404 for "no matching publications" never happened. Zero matches come back as 200 with total 0.

### A6. Recommendations for the publications part of the rewrite
- Expose only pmids, core_project_nums (with wildcards; uppercase the input, since the field is case-sensitive) and, carefully, appl_ids (prefer resolving to core project first).
- Validate input on the client: non-empty arrays, numeric PMIDs, and no unknown keys.
- Default to sort_field "pmid". Cap offset+limit at 10,000.
- Deduplicate PMIDs before enrichment.
- Report the number of unique PMIDs separately from the row total.

## B. Official documentation vs live behavior

### B1. Sources fetched
- https://api.reporter.nih.gov/ (Swagger UI plus a long help page;[^reporter-docs] the same HTML is served for ?urls.primaryName=V2.0).
- https://api.reporter.nih.gov/swagger/v2/swagger.json: OpenAPI, "NIH RePORTER API" version 2.0, with only 2 paths: POST /v2/projects/search and POST /v2/publications/search. /swagger/v1/swagger.json gives 404.
- documents/Data Elements for RePORTER Project API_V2.pdf (51 pages, data dictionary) and documents/Sample RePORTER API Request Matching ExPORTER Project Files.pdf (11 pages).

### B2. Rate limit and usage policy (home page, quoted)
- "it is recommended that users post no more than one URL request per second and limit large jobs to either weekends or weekdays between 9:00 PM and 5:00 AM EST. Failure to comply with this policy may require administrators to block your IP address."
- The footer adds that RePORTER "reserves the right to block IP addresses that fail to adhere to instructions in the system's robots.txt files or submit requests at a rate that negatively impacts service delivery", and points to bulk data at https://reporter.nih.gov/exporter/.
- Also: "NIH RePORTER APIs do not support fuzzy, proximity, or range based searches except where specified."
- The support contact is the address listed on the home page; it is not reproduced here.

### B3. Documented pagination
- Projects: offset is non-negative, max 14,999, and "shall not exceed total records count". limit defaults to 50, max 500.
- Publications: offset max 9,999 (matches live behavior). limit defaults to 50, max 500.
- The swagger schema text says "System imposed limit is 50". That is wrong: 50 is the default and 500 is the max.
- Other request fields:
  - `search_id`: re-run a previous search with `{"search_id":"..."}` and no other criteria.
  - `exclude_fields`
  - `is_initial_search` (in the schema, undocumented).

### B4. Project search criteria
Criteria keys must be snake_case. The swagger schema shows camelCase names (fiscalYears, piNames, ...), but those are silently ignored. Live: `{"criteria":{"fiscalYears":[2020]}}` gave total 2,984,443, while `{"fiscal_years":[2020]}` gave 82,431. Do NOT generate the client from the OpenAPI property names.

Documented criteria:
- `use_relevance` (bool): puts the closest matches on top.
- `fiscal_years` (int[]): an empty [] means all years.
- `include_active_projects` (bool)
- `pi_names` / `po_names` ([{any_name, first_name, last_name}], plus middle_name in the schema): names are wildcard by default, and multiple entries are ORed.
- `org_names` (string[]): implicit wildcard; "JOHNS" matches JOHNS HOPKINS.
- `org_names_exact_match` (string[])
- `pi_profile_ids` (int[])
- `org_cities` (string[])
- `org_states` (string[]): 2-letter codes, no wildcard.
- `org_countries` (string[]): e.g. "UNITED STATES".
- `project_nums` (string[]): full or core numbers, with * wildcard. The docs recommend against a leading wildcard. Example: "5UG1HD0784*", "1r03ai1*".
- `project_num_split` ({appl_type_code, activity_code, ic_code, serial_num, support_year, full_support_year, suffix_code}): all specified parts must match.
- `appl_ids` (int[])
- `agencies` (string[]): e.g. "NIGMS", "AHRQ".
- `is_agency_admin`, `is_agency_funding` (bool)
- `activity_codes` (string[])
- `award_types` (string[]): "1".."9"; use "4C"/"4N" for type 4.
- `dept_types` (string[])
- `cong_dists` (string[]): e.g. "PR-98", "MI-12".
- `opportunity_numbers` (string[])
- `spending_categories` ({values: int[], match_all: bool}). The docs example uses "Values" and the string "false". The PDF lists the category codes, e.g. 5654.
- `funding_mechanism` (string[]): "SB","RP","RC","OR","TR","TI","CO","IM","IAA","SRDC","Other". "Other" means UK+OT+CP. This matches the known fact that "R" gives 400.
- `advanced_text_search` ({operator: "and"|"or"|"advanced", search_field: "projecttitle,terms,abstracttext" or "all"/"", search_text}): default "and". Quotes give an exact phrase, and stop words are dropped.
- Date ranges `{from_date, to_date}`, either end may be empty: `project_start_date`, `project_end_date`, `award_notice_date`, `date_added` (data from 2011-01-01).
- `award_amount_range` ({min_amount, max_amount})
- `exclude_subprojects`, `multi_pi_only`, `newly_added_projects_only`, `multi_year_award_flag`, `sub_project_only` (bool)
- `covid_response` (string[]): "All","Reg-CV","CV","C3","C4","C5","C6".
- `organization_type` (string[]): e.g. "SCHOOLS OF MEDICINE".
- In the schema only, undocumented and untested: foa, cooperative_agreement_codes, outcomes_only, arra_type, publications_search.

### B5. Documented include_fields names (PascalCase, from the PDF and swagger examples)
- ApplId, ActivityCode, AgencyIcAdmin, AwardType, ArraFunded, AwardNoticeDate, BudgetStart, BudgetEnd, CfdaCode, CoreProjectNum, OrganizationType, OpportunityNumber, ProjectNum, AgencyIcFundings, FundingMechanism, MechanismCodeDc, FiscalYear, SpendingCategoriesDesc, SpendingCategories
- Organization (an object containing org_name, org_city, org_state, org_country, dept_type, org_duns, org_ueis, primary_duns, primary_uei, org_fips, org_ipf_code, org_zipcode, external_org_id)
- CongDist, PhrText, PrincipalInvestigators, ProgramOfficers, ProjectStartDate, ProjectEndDate, PrefTerms, ProjectTitle, ProjectSerialNum, FullStudySection, SubprojectId, ProjectNumSplit, DirectCostAmt, IndirectCostAmt, AwardAmount, IsActive, IsNew, ContactPiName, CovidResponse, Terms, AbstractText, AgencyCode, ProjectDetailUrl, DateAdded
- The swagger examples also use "AllText", and the home page lists OrgName, OrgCity, OrgState, OrgStateName, DeptType and OrgCountry. These are unverified as standalone include fields; the PDF puts them under Organization.
- Live, a full record also contains geo_lat_lon and multiyear_award_flag, which are not in the PDF. Verified with exclude_fields ["AbstractText","PhrText","Terms","PrefTerms"] on appl_id 9988475: those four keys were absent and 42 others were present.

### B6. Documented sort fields
There is no official list of project sort fields. The examples use "project_start_date" and "appl_id". For publications, the home page uses "coreproject", and the swagger examples use "core_project_nums", "pmids" and "appl_ids". The live results are in A4.

### B7. Discrepancies, with live checks
1. Swagger uses camelCase property names, but the wire format is snake_case. camelCase is silently ignored (B4 evidence).
2. Projects `project_nums` is case-insensitive, and trailing wildcards work:
   - `{"project_nums":["1r03ai1*"]}` gave 684; the first record is 1R03AI196996-01.
   - `{"project_nums":["R01GM12345*"]}` gave 11 (R01GM123455 and R01GM123456 years).
   - `{"project_nums":["5R01GM123456*"]}` gave 4 (-06, -05, -04, -02).
   - Publications `core_project_nums` is case-sensitive (A2).
3. The PDF data dictionary lists "opportunity_number" as a payload criterion, but the real key is `opportunity_numbers`:
   - `{"opportunity_numbers":["PAR-18-218"]}` gave 6, all with opportunity_number PAR-18-218.
   - `{"opportunity_number":["PAR-18-218"]}` gave 2,984,443 (ignored).
   - The PDF's PayloadCriteriaName values "terms", "projecttitle" and "abstracttext" are advanced_text_search search_field values, not top-level keys.
4. `publications_search` exists in the projects schema but is ignored. Each of these gave total 2,984,443:
   - `{"publications_search":{"pm_id":["32995509"]}}`
   - `{"publications_search":{"publications_text_search":"protein evolution"}}`
   - `{"publications_search":{"core_project_nums":["R01GM123456"]}}`
   - Other spellings are unverified.
5. search_id reuse works: `{"search_id":"PEPbiTOyIUqZnBtOEFSYhA","include_fields":[...]}` returned the original result (total 1, appl_id 9988475).
6. meta.properties.URL is malformed, with one slash: "https:/reporter.nih.gov/search/<id>/projects". Fix it client-side.
7. Projects offset: 15000 gives 400 "Maximum offset is 14,999." in 0.7 s. Deep offsets were extremely slow for `{"fiscal_years":[2020],"include_fields":["ApplId"]}` (total 82,431):

   | offset | limit | result |
   |---|---|---|
   | 0 | 1 | 5.3 s |
   | 5000 | 1 | 1.1 s |
   | 9500 | 500 | 2.2 s |
   | 9999 | 1 | timed out after 90 s |
   | 9999 | 2 | 79 s |
   | 10000 | 1 | timed out after 90 s |
   | 14999 | 1 | timed out after 60 s and again after 180 s |

   These were observed while another agent was probing at the same time, so they may be partly load-related. In practice, keep offset+limit ≤ 10,000 for projects too, and split larger queries (by fiscal year, agency, and so on).
8. The swagger says 404 means "no matching publications". Live, zero matches return 200 with total 0. Unknown sort_field and negative offset return 500 rather than 400.

## C. Publication enrichment

### C1. NCBI ESummary
URL: https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=...&retmode=json&tool=nih-reporter-mcp. No email was ever sent.
- **Shape**: {"header":{"type":"esummary","version":"0.3"},"result":{"uids":["32995509"],"32995509":{...}}}. Per-uid fields include:
  - uid, pubdate ("2018"), epubdate ("2018 Jan 18"), source ("Synth Biol (Oxf)"), fulljournalname ("Synthetic biology (Oxford, England)")
  - authors [{name:"Subramanian SK", authtype, clusterid}], lastauthor, sortfirstauthor
  - title, sorttitle, volume ("3"), issue ("1"), pages ("ysx008"), elocationid ("doi: 10.1093/synbio/ysx008")
  - lang, issn, essn, nlmuniqueid, pubtype ["Journal Article"], recordstatus, pubstatus
  - articleids [{idtype:"pubmed"|"pmc"(PMC7445780)|"pmcid"|"doi"(10.1093/synbio/ysx008)|"pii", idtypen, value}]
  - history [{pubstatus, date}], references, attributes (["Has Abstract"], a useful flag), pmcrefcount (14)
  - sortpubdate ("2018/01/18 00:00"), doctype, and book fields
  - It has NO abstract.
- **Errors (all return HTTP 200)**:
  - Missing PMID: `id=99999999999` gives result["99999999999"] = {"uid":"99999999999","error":"cannot get document summary"}. With a valid id in the same call, the valid one still returns normally.
  - Non-numeric: `id=abc` gives top-level "error":"Invalid uid abc at position= 0" and uids []. `32995509,abc` returns the valid record plus the top-level error.
  - `id=0` gives uids [].
  - No id gives {"esummaryresult":["Empty id list - nothing todo"]}.
  - Too many ids gives top-level "error":"Too many UIDs in request. Maximum number of UIDs is 500 for JSON format output."
  - The client must check the top-level `error`, the per-uid `error` and `esummaryresult`. The HTTP status is not enough.
- **Batch size (ids from range 32995000+)**:
  - GET with 200 ids (URL 1,907 chars), 300 (2,807) and 400 (3,707) all gave 200.
  - GET with 450 (4,157), 500 and 1000 gave HTTP 414 "Submitted URI too large!". The URL limit is about 4 KB.
  - POST (application/x-www-form-urlencoded) with 500 ids gave 200 with all 500 uids (~980 KB, 5.0 s).
  - POST with 501, 1000, 5000, 10000 and 11000 ids gave the "Maximum number of UIDs is 500 for JSON" error.
  - So: POST in chunks of 500 or fewer for JSON. A larger cap may apply to XML output; unverified.
- **Rate limits**:
  - Without a key the response headers are X-RateLimit-Limit: 3 and X-RateLimit-Remaining.
  - A burst of 6 parallel requests gave 3×200 and 3×HTTP 429, with header Retry-After: 2 and body {"error":"API rate limit exceeded","api-key":"<client IP redacted>","count":"4","limit":"3"}.
  - The documented 10 req/s with api_key is unverified (no key available). Use the header to detect the tier.
  - The client should throttle to under 3/s (or under 10/s with a key) and retry 429 after Retry-After.
- **Abstracts need EFetch**: efetch.fcgi?db=pubmed&id=32995509,22642909&rettype=abstract&retmode=xml&tool=nih-reporter-mcp gave 200 text/xml (45.6 KB for 2 records):
  - PubmedArticleSet/PubmedArticle/MedlineCitation, containing PMID, Article/ArticleTitle, Article/Abstract/AbstractText, Journal/Title, PubDate, MeshHeadingList, KeywordList, and GrantList/Grant/GrantID (11 grants across the two records, useful for cross-checking), plus PubmedData/ArticleIdList (doi, pmc, pii).
  - Structured abstracts have several AbstractText elements with a Label attribute; join them.
  - retmode=text returns a citation-style plain text block that includes the abstract.
  - EFetch batch limits were not tested; use POST and modest chunks (about 200).

### C2. iCite
URL: https://icite.od.nih.gov/api/pubs?pmids=... (GET).
- **Shape**: {"data":[{...}]}, with no meta. Fields include:
  - _id, pmid, title, doi, authors [{lastName, fullName "Subramanian, Subu K", firstName}], year (2018), journal ("Synth Biol (Oxf)", abbreviated)
  - is_research_article, citation_count (11), field_citation_rate, expected_citations_per_year, citations_per_year, relative_citation_ratio (0.297), nih_percentile (18.1)
  - human / animal / molecular_cellular, apt, x_coord / y_coord, is_clinical, cited_by_clin, citedByClinicalArticle, cited_by [pmids], citedByPmidsByYear, references [pmids], provisional
  - No volume, issue, pages, PMCID or abstract.
- `fl=pmid,title,journal,year,doi,citation_count,relative_citation_ratio,nih_percentile,authors` trims the response. With fl, authors come back as fullName only. The single-record endpoint /api/pubs/32995509 ignored fl.
- **Missing PMIDs are silently dropped**: `pmids=32995509,99999999` returned 1 record, and `pmids=99999999` returned [].
- **DANGER**: an unparseable or missing pmids parameter returns the first 1000 PMIDs in the database (pmid 1, 2, 3, ...) with HTTP 200. Seen with `pmids=abc`, `pmids=99999999999` (int overflow) and no pmids at all. The client must validate that PMIDs are 1–8 digit integers and post-filter the response to the requested set.
- **Batch limit in practice**: GET with 400 ids (URL 3,647 chars) returned 400 records. 500 ids (4,547 chars) and 1000 gave HTTP 413 "Request Entity Too Large". POST (JSON or form) gave HTTP 401. So use GET chunks of 400 or fewer. The documented 1000-PMID cap cannot be reached because of URL length.
- iCite rate limits: no rate-limit headers were seen, and the limit is unverified. Throttle to about 1–3 req/s anyway.

### C3. Recommended enrichment design
1. Get PMIDs from RePORTER publications (core_project_nums, sort pmid), deduplicate, and validate them as integers.
2. Base metadata: ESummary via POST, ≤500 ids per call, with tool=nih-reporter-mcp and an optional NCBI_API_KEY env var (raises 3/s to 10/s). Throttle using the X-RateLimit headers, retry 429 after Retry-After, and check every error channel (top-level error, per-uid error, esummaryresult). Map:
   - title
   - journal = fulljournalname (abbreviation = source)
   - pub_date = pubdate, sortable date = sortpubdate
   - authors = authors[].name
   - volume, issue, pages
   - doi = articleids where idtype=="doi" (fallback: parse elocationid)
   - pmcid = articleids where idtype=="pmc"
   - has_abstract = "Has Abstract" in attributes
3. Optional impact metrics: iCite GET in chunks of ≤400 with fl=pmid,citation_count,relative_citation_ratio,nih_percentile,is_research_article,year. Validate input and post-filter as described in C2. iCite can also serve as a no-key fallback for title, authors, journal, year and doi.
4. Abstracts on demand only: EFetch with rettype=abstract&retmode=xml (POST, about 200 ids per call), joining labeled AbstractText sections.
5. Cache by PMID (the metadata rarely changes) to stay within NIH's 1 req/s and NCBI's 3 req/s.

Unverified items: the 10 req/s rate with api_key, EFetch and XML-mode ESummary batch caps, iCite rate limits, other spellings for publications_search, and the schema-only project criteria (foa, cooperative_agreement_codes, outcomes_only, arra_type).

[^publications-endpoint]: Live NIH RePORTER /v2/publications/search endpoint
[^reporter-docs]: NIH RePORTER API home page and help
[^swagger]: RePORTER v2 OpenAPI spec, as fetched
