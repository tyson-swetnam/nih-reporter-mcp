---
type: Reference
title: "Project search criteria"
description: "The criteria object shared by search_awards and summarize_awards: every filter, its constraints and how the server translates it for RePORTER."
tags: [tools, criteria, search, reporter]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: criteria-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/schemas/criteria.js
    title: "src/schemas/criteria.js (criteria schema and buildProjectCriteria)"
  - id: projects-probe
    resource: /research/projects-endpoint-probe-2026-12.md
    title: "NIH RePORTER v2 /v2/projects/search: findings from live probing"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

`search_awards` and `summarize_awards` take the same `criteria` object. All filters you give are combined with **AND**. Multiple values inside one filter are combined with **OR**.

**Object-level rules:**
- At least one criterion must have a value other than `false`. `agency_match` doesn't count on its own. An empty search would return all ~3 million projects.[^projects-probe]
- `exclude_subprojects` and `sub_project_only` cannot both be `true`.
- `agency_match` requires `agencies`.
- For boolean flags, only `true` is sent to the API. `false` means "don't filter".

String lists (`org_names`, `org_cities` and so on) hold 1 to 100 non-empty strings, trimmed.[^criteria-source]

## Text and people

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `text_search` | object | see below | Full-text search over title, abstract and terms. Whole words only: no stemming, no wildcards. |
| `text_search.query` | string | 1 to 1000 chars | Words to search. `"double quotes"` give an exact phrase in every mode. With `operator: "advanced"`, `AND`, `OR`, `NOT` and parentheses work. |
| `text_search.operator` | `"and"` \| `"or"` \| `"advanced"` | default `"and"` | `and`: all words. `or`: any word. `advanced`: a boolean expression; plain words are ORed. |
| `text_search.fields` | array of `"projecttitle"` \| `"abstracttext"` \| `"terms"` | ≥ 1 item; optional | Fields to search, ORed across fields. Leave it out to search all three. |
| `pi_names` | array of string \| name object | 1 to 50 | PI names, ORed. See [Name matching](#name-matching). |
| `pi_profile_ids` | int[] | 1 to 100, positive | NIH PI profile IDs (exact). |
| `po_names` | array of string \| name object | 1 to 50 | Program officer names; same rules as `pi_names`. |
| `multi_pi_only` | boolean | | `true`: only projects with more than one PI. |

### Name matching

- A **string** is one of `"First Last"`, `"Last, First [Middle]"` or a single name.
  - With a comma, it is split into `last_name`, `first_name` and `middle_name`.
  - Without a comma, it is sent as `any_name`, which means every word must appear somewhere in the first, middle or last name.
- A **name object** is `{any_name?, first_name?, middle_name?, last_name?}` and needs at least one of `any_name`, `first_name` or `last_name`.
- All matching is a case-insensitive **substring** match on each word. `"Abbo"` matches both "Abbott" and "Benhabbour".[^api-notes]

## Organizations and location

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `org_names` | string[] | 1 to 100 | Every word must appear in the name (case-insensitive, any order). `"NEW MEXICO"` also matches NEW MEXICO STATE UNIVERSITY; `"NEW MEXICO HEALTH"` also matches NEW MEXICO STATE DEPARTMENT OF HEALTH. |
| `org_names_exact_match` | string[] | 1 to 100 | **Exact** name, case-insensitive, e.g. `"UNIVERSITY OF NEW MEXICO"`. |
| `org_cities` | string[] | 1 to 100 | Case-insensitive **prefix** match. |
| `org_states` | string[] | 1 to 60; 2 letters | US state or territory postal codes. Uppercased for you (the API is case-sensitive). |
| `org_countries` | string[] | 1 to 100 | Full country names, e.g. `"UNITED STATES"`, `"CANADA"`. `"US"` matches nothing. |
| `cong_dists` | string[] | 1 to 100; `XX-NN` | Congressional districts, e.g. `"NM-01"`. Uppercased for you. |
| `dept_types` | string[] | 1 to 100 | Department type, exact and case-insensitive, e.g. `"PSYCHIATRY"`. |
| `organization_type` | string[] | 1 to 100 | Organization type name, exact and case-insensitive, e.g. `"SCHOOLS OF MEDICINE"`, `"Domestic For-Profits"`. |

## Time

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `fiscal_years` | int[] | 1 to 50; each 1985 to 2100 | Fiscal years. |
| `include_active_projects` | boolean | | `true`: **also** include currently active projects from other fiscal years. With `fiscal_years` this widens the results (a union). On its own it returns only active projects. |
| `project_start_date` | date range | | Project start date. |
| `project_end_date` | date range | | Project end date. |
| `award_notice_date` | date range | | Award notice date. |
| `date_added` | date range | | Date the record was added to RePORTER. |
| `newly_added_projects_only` | boolean | | `true`: only projects from the most recent weekly data load. |

A **date range** is `{from_date?, to_date?}`. Dates are `YYYY-MM-DD`; give at least one, and `from_date` must be on or before `to_date`. Both ends are inclusive. The server sends `to_date` as `<date>T23:59:59`, because the API otherwise compares it as midnight at the start of that day and misses records stamped later in the day.[^api-notes]

## Funding

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `agencies` | string[] | 1 to 50; each 2 to 20 chars, uppercased | IC or agency abbreviations: `"NCI"`, `"NIMH"`, `"NIGMS"`, `"OD"`, `"NIH"`, `"AHRQ"`, `"FDA"`, `"VA"`, `"ALLCDC"` (all of CDC; `"CDC"` matches almost nothing), `"NIOSH"`, `"HRSA"`, `"SAMHSA"`, `"ACF"`. IC codes such as `"MH"` match nothing. |
| `agency_match` | `"admin"` \| `"funding"` \| `"admin_or_funding"` | needs `agencies` | `admin` (the API default): administering IC. `funding`: any funding IC. `admin_or_funding`: either one. |
| `activity_codes` | string[] | 1 to 100; exactly 3 letters/digits, uppercased | e.g. `["R01", "R21", "U54", "K99"]`. No wildcards. |
| `award_types` | string[] | 1 or more of `"1"`–`"9"`, `"4C"`, `"4N"` | Application type: 1 new, 2 renewal, 3 supplement, 4 extension (`"4"` matches both 4C and 4N), 5 non-competing continuation, 6–9 changes of organization, grantee or IC. These must be **strings**. |
| `funding_mechanism` | string[] | 1 or more of the codes below | Funding mechanism codes. |
| `award_amount_range` | object | see below | Award amount in USD; give one bound or both. |
| `award_amount_range.min_amount` | int | 0 to 2,147,483,647 | Inclusive minimum. |
| `award_amount_range.max_amount` | int | 0 to 2,147,483,647 | Inclusive maximum; must be ≥ `min_amount`. |
| `opportunity_numbers` | string[] | 1 to 100 | Funding opportunity number, case-insensitive **substring**, e.g. `"RFA-MH-18-702"`, `"PAR-18"`. |
| `spending_categories.values` | int[] | 1 to 100; ≥ 0 | NIH RCDC spending category IDs. |
| `spending_categories.match_all` | boolean | default `false` | `true`: the project must have every category. `false`: any of them. |
| `covid_response` | string[] | 1 or more of the codes below | COVID-19 funding source (exact, case-sensitive codes). |
| `multi_year_award_only` | boolean | | `true`: only multi-year funded awards. Sent to the API as `multi_year_award_flag`. |

If you give only one amount bound, the server fills in the other (0 or 2,147,483,647), because the API silently ignores a one-sided range.[^projects-probe]

**`funding_mechanism` codes:**

| Code | Meaning |
|---|---|
| `RP` | Non-SBIR/STTR research projects |
| `SB` | SBIR/STTR small business awards |
| `RC` | Research centers |
| `OR` | Other research-related |
| `TR` | Training, individual |
| `TI` | Training, institutional |
| `CO` | Construction grants |
| `NSRDC` | R&D contracts (non-SBIR/STTR) |
| `SRDC` | SBIR/STTR R&D contracts |
| `IAA` | Interagency agreements |
| `IM` | Intramural research |
| `Other` | Other / unknown mechanisms |

**`covid_response` codes:**

| Code | Meaning |
|---|---|
| `All` | Any COVID-19 related funding |
| `Reg-CV` | Regular appropriations, COVID-19 research |
| `CV` | Coronavirus Preparedness and Response Supplemental Appropriations Act, 2020 |
| `C3` | CARES Act |
| `C4` | Paycheck Protection Program and Health Care Enhancement Act |
| `C5` | Coronavirus Response and Relief Supplemental Appropriations Act, 2021 |
| `C6` | American Rescue Plan Act of 2021 |

## Identifiers and subprojects

| Parameter | Type | Constraints | Description |
|---|---|---|---|
| `project_nums` | string[] | 1 to 500; ≥ 3 chars; no leading `*` | Full (`"5R01GM123456-06"`) or core (`"R01GM123456"`) numbers. Case-insensitive. A trailing `*` wildcard works (`"R01GM1234*"`). A core number also matches the award's subprojects. |
| `appl_ids` | int[] | 1 to 500; positive | Application IDs (exact). |
| `exclude_subprojects` | boolean | | `true`: leave out subprojects of multi-project awards (P01, P30, U54, ...). |
| `sub_project_only` | boolean | | `true`: return only subprojects. |

[^projects-probe]: NIH RePORTER v2 /v2/projects/search: findings from live probing
[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
[^criteria-source]: src/schemas/criteria.js (criteria schema and buildProjectCriteria)
