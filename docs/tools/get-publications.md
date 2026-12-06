---
type: MCP Tool
title: "get_publications"
description: "PubMed publications linked to NIH-funded projects, by core project number, project number, appl_id or PMID, enriched from PubMed and iCite."
resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/get-publications.js
tags: [tools, publications, pubmed, icite]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-06T19:13:46Z" }
sources:
  - id: tool-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/get-publications.js
    title: "src/tools/get-publications.js (input schema and handler)"
  - id: publications-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/api/publications.js
    title: "src/api/publications.js (RePORTER, PubMed, iCite pipeline)"
  - id: publications-probe
    resource: /research/publications-docs-enrichment-probe-2026-12.md
    title: "NIH RePORTER v2 research report: publications, official docs, NCBI and iCite enrichment"
---

PubMed publications that acknowledge NIH-funded projects. RePORTER's publication search only returns link rows `{coreproject, pmid, applid}` and **cannot search by keyword, year or author**.[^publications-probe] To find publications on a topic, find the projects with `search_awards` first, then pass their core numbers here.

## Input

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `criteria` | object (**required**) | | Give at least one of the four filters below. |
| `criteria.core_project_nums` | string[] | | 1 to 1000; ≥ 3 chars; uppercased. Core numbers, e.g. `"R01GM123456"`; a full number such as `"5R01GM123456-06"` is converted to its core. `*` wildcards work anywhere: `"R01GM1234*"`, `"*GM123456"`. |
| `criteria.project_nums` | string[] | | 1 to 1000; ≥ 3 chars. Full numbers such as `"5R01GM123456-06"`, converted to core numbers. A number that isn't recognizable returns `INVALID_PARAMS`; put wildcards and non-standard numbers in `core_project_nums`. |
| `criteria.appl_ids` | int[] | | 1 to 100; positive. Converted to core project numbers through one project search first. If none match, returns `NOT_FOUND`. |
| `criteria.pmids` | (int \| numeric string)[] | | 1 to 5000. PubMed IDs. Strings must be 1 to 9 digits. |
| `pagination` | object | `{offset: 0, limit: 25}` | See [Pagination](conventions.md#pagination). Window: 10,000 link rows. |
| `sort_order` | `"desc"` \| `"asc"` | `"desc"` | Order by PMID. `desc` lists the newest publications first. |
| `enrich` | boolean | `true` | Add title, journal, authors, date, DOI and PMCID from PubMed. |
| `include_citation_metrics` | boolean | `false` | Add NIH iCite citation metrics. |

**How the filters combine:**
- `core_project_nums`, `project_nums` and `appl_ids` are merged into one list of core numbers, so they are ORed with each other.
- That list is ANDed with `pmids`. For example, `pmids` plus `core_project_nums` returns only those PMIDs that are linked to those projects.

## Behavior

1. If `appl_ids` were given, one project search finds their core numbers.
2. `POST /v2/publications/search`, always sorted by `pmid` for stable paging. The default RePORTER sort gives ties in random order.[^publications-probe]
3. Pagination counts **link rows**, not publications. One PMID funded by several matching projects appears as several rows, which are merged into one item. So a page can hold fewer items than `limit`; `meta.unique_pmids_in_page` gives the item count. When a page boundary cuts through a PMID's rows, one extra request fetches that PMID's remaining rows, so every item lists all of its matching projects[^publications-source] (the PMID can then also appear at the edge of the neighbouring page).
4. With `enrich` (and PubMed enrichment enabled; see `NCBI_ENRICHMENT_ENABLED`), PubMed ESummary is called by POST in batches of 200 PMIDs. Summaries are cached per PMID. A PMID that PubMed can't find gets `title: null`.[^publications-source]
5. With `include_citation_metrics`, iCite is called by GET in batches of 300 PMIDs, and the response is filtered to the requested PMIDs.
6. If PubMed or iCite fails, the publications are still returned. `meta.enrichment_error` explains what failed, and `meta.enriched` is `false` if PubMed failed.

Abstracts are not included. Use `has_abstract` and the `pubmed_url` to find them.

## Output

| Field | Contents |
|---|---|
| `meta` | [Page metadata](conventions.md#pagination) (`returned` = link rows on the page), plus `unique_pmids_in_page`, `enriched` and `enrichment_error?` |
| `request` | The publication `criteria` sent to RePORTER, after conversion to core numbers |
| `publications[]` | One item per PMID; fields below |

| Item field | Source | Contents |
|---|---|---|
| `pmid` | RePORTER | int |
| `core_project_nums[]` | RePORTER | Matching core projects on this page that cite it |
| `appl_ids[]` | RePORTER | Latest application ID for each of those projects |
| `pubmed_url` | built | `https://pubmed.ncbi.nlm.nih.gov/<pmid>/` |
| `title`, `journal`, `journal_abbreviation`, `pub_date`, `pub_year`, `volume`, `issue`, `pages`, `authors[]`, `doi`, `pmcid`, `pub_types[]`, `has_abstract` | PubMed (with `enrich`) | `authors` lists only author-type entries, not collective names |
| `citation_metrics` | iCite (with `include_citation_metrics`) | `{citation_count, relative_citation_ratio, nih_percentile, expected_citations_per_year, is_research_article, is_clinical}`, or `null` if iCite has no record |

## Examples

```json
{ "criteria": { "core_project_nums": ["R01GM123456"] }, "include_citation_metrics": true }
```

```json
{ "criteria": { "project_nums": ["5R33MH125126-04"], "appl_ids": [10915463] }, "pagination": { "limit": 100 }, "enrich": false }
```

[^publications-probe]: NIH RePORTER v2 research report: publications, official docs, NCBI and iCite enrichment
[^publications-source]: src/api/publications.js (RePORTER, PubMed, iCite pipeline)
[^tool-source]: src/tools/get-publications.js (input schema and handler)
