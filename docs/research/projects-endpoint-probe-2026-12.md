---
type: Research Report
title: "NIH RePORTER v2 /v2/projects/search: findings from live probing"
description: "Evidence from live probes of the RePORTER project search endpoint: silent-failure traps, criteria semantics, sorting, paging and errors."
resource: https://api.reporter.nih.gov/v2/projects/search
tags: [research, reporter, projects, evidence]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:18:41Z" }
sources:
  - id: projects-endpoint
    resource: https://api.reporter.nih.gov/v2/projects/search
    title: "Live NIH RePORTER /v2/projects/search endpoint"
  - id: swagger
    resource: /research/reporter-v2-swagger.json
    title: "RePORTER v2 OpenAPI spec, as fetched"
---

**How the probing was done:** all calls were live POSTs to https://api.reporter.nih.gov/v2/projects/search, made 2026-12-04 with at least 1.5 s between requests.[^projects-endpoint] The repo was not touched.

**Evidence:** raw probe logs were temporary and are not kept in the repo. The official OpenAPI spec as fetched is saved at `docs/research/reporter-v2-swagger.json`.[^swagger]

**Baselines used below:**
- `{"criteria":{"fiscal_years":[2024]}}` returns total=83541.
- An empty criteria object `{}` returns the whole database, 2984443.
- `fiscal_years:[2024]` plus `org_states:["NM"]` returns 327.

---
## 0. Traps the MCP must handle (highest priority)

1. **A one-sided `award_amount_range` is silently ignored.**
   - `{"fiscal_years":[2024],"award_amount_range":{"min_amount":10000000}}` returns 83541. `{max_amount:1000}`, `{max_amount:0}`, `{max_amount:-1}`, and `{has_value:true,min_amount:10000000}` also return 83541.
   - The client must always send both bounds, filling the missing one with 0 or 2147483647.
   - A `max_amount` of 1000000000000 returns **HTTP 500**, so it seems capped at int32.
   - Both bounds are inclusive. `{min:688629,max:688629}` returns exactly 1 record, the nm record.
2. **`advanced_text_search` without `search_field` is silently ignored.** `{"operator":"and","search_text":"electroconvulsive"}` returns 83541. An empty `search_text` also returns 83541.
   - A missing or empty `operator` defaults to **OR**. "electroconvulsive titration" in the title with no operator returns 8, the same as "or"; "and" returns 1.
   - This contradicts the docs, which say AND is the default.
3. **`is_agency_admin:false` together with `is_agency_funding:false` removes the `agencies` filter entirely.** `{"fiscal_years":[2024],"agencies":["NCI"],"is_agency_admin":false,"is_agency_funding":false}` returns 83541.
4. **Unknown criteria keys are silently ignored.** Tried and ignored, each returning the full total:
   - org_zipcodes, org_zip_codes, org_fips, org_types
   - cfda_codes, cfda_code, org_duns, org_ueis, ic_codes, org_ipf_codes, external_org_ids
   - core_project_nums, is_active, terms, geo, project_title, mechanism_code_dc, study_sections
   - arra_funded (as a string, a list or a bool)
   - publications_search
   - full_study_sections with `irg_code`
5. **Key matching ignores case but not underscores.**
   - Keys that work: `FISCAL_YEARS` (83541), `Criteria` (83541), `Limit` (limit=2 honoured), and the nested `spending_categories.Values` (16954, same as `values`).
   - Keys that are ignored: `FiscalYears` (2984443) and `MatchAll` (33123, which is what `match_all:false` gives).
6. **Some value matching is case-sensitive.**
   - `org_states`: "nm" returns 0, "Nm" returns 0, "NM" returns 327.
   - `cong_dists`: "nm-01" returns 0.
   - `covid_response`: "reg-cv" returns 400.
   - Most other string filters ignore case (see section 2).
7. **`include_fields` has several pitfalls.**
   - An empty list `[]` returns empty objects `{}` (1 result, no keys).
   - Invalid names are dropped silently: `["ApplId","FooBar"]` returns only `appl_id`.
   - The docs' own example names `OrgName`, `OrgCity` and `OrgState` return nothing.
8. **`exclude_fields` only accepts PascalCase.** `["AbstractText","Terms","PrefTerms","PhrText"]` removes those keys. `["abstract_text"]` is silently ignored and every key comes back.
9. **`meta.properties.URL` is malformed.** It reads `"https:/reporter.nih.gov/search/<search_id>/projects"`, with a single slash. Build the URL yourself from `search_id`.
10. **Sending `search_id` overrides `criteria`.** `{"search_id":"iETi8O0MQUK0REzgLBlTHw","criteria":{"fiscal_years":[2023]}}` returned that search's total of 327, ignoring the 2023 criteria. A bogus `search_id` returns HTTP 500.
11. **`agencies:["CDC"]` matches only 15 records across all years; `"ALLCDC"` matches 55810.** The CDC parent code is ALLCDC.
12. **`date_added` `to_date` counts as midnight at the start of that day.** `{"from_date":"2026-11-28","to_date":"2026-11-28"}` returns 0, but `"to_date":"2026-11-28T23:59:59"` returns 114 (those records are stamped 2026-11-28T17:03:58). To include a whole day, send T23:59:59 or the next day.
13. **Activity codes must be exactly 3 characters.** "R", "R0" and "R011" each return 400 `{"message":"Not a valid request."}`. "XYZ" returns 200 with total 0.
14. **Error bodies come in two shapes** (see section 7). Most `sort_field` values are fatal with HTTP 500 (see section 3).
15. **Field-null patterns depend on record type** (see section 6).

---
## 1. Sample records saved

All are in sample records and sample records.

| Label | appl_id | Project number | Notes |
|---|---|---|---|
| nm | 10771306 | 5R33MH125126-04 | UNM HSC, PI Christopher C Abbott (profile 10603393), PO JOVIER D EVANS, NIMH, opportunity_number RFA-MH-18-702, cong_dist NM-01, dept PSYCHIATRY, org type SCHOOLS OF MEDICINE (code 10) |
| u54 | 10915463 | 5U54CA156732-14 | Multi-PI, PAR-18-767 |
| sbir | 11040436 | 3R44DE031461-03S1 | Mechanism SB, org type Domestic For-Profits (FP) |
| sub | 10767874 | 5P42ES027725-05 | subproject_id "6891" (a string) |
| contract | 11063079 | 273201600003I-P00005-759602100003-1 | — |
| va | 10784598 | 5IK2RX004298-02 | — |
| intramural | 11188829 | 1ZIDBC012090-03 | — |
| covid | 10625931 | 3UM1AI109565-10S1 | covid_response ["C5"] |

A full record has 46 top-level keys:

appl_id, subproject_id, fiscal_year, project_num, project_serial_num, organization, award_type, activity_code, award_amount, is_active, project_num_split, principal_investigators, contact_pi_name, program_officers, agency_ic_admin, agency_ic_fundings, cong_dist, spending_categories, project_start_date, project_end_date, organization_type, geo_lat_lon, opportunity_number, full_study_section, award_notice_date, is_new, mechanism_code_dc, core_project_num, terms, pref_terms, abstract_text, project_title, phr_text, spending_categories_desc, agency_code, covid_response, arra_funded, budget_start, budget_end, cfda_code, funding_mechanism, direct_cost_amt, indirect_cost_amt, project_detail_url, date_added, multiyear_award_flag

---
## 2. Criteria semantics

All results below were checked at record level unless marked otherwise. "Base fy" means the criteria also included `fiscal_years:[2024]`.

**Official criteria list from the swagger `ProjectSearchCriteriaDto`:** use_relevance, fiscal_years, include_active_projects, pi_names, po_names, org_names, org_names_exact_match, pi_profile_ids, org_cities, org_states, project_nums, org_countries, appl_ids, project_num_split, agencies, is_agency_admin, is_agency_funding, activity_codes, cooperative_agreement_codes, award_types, dept_types, cong_dists, foa, opportunity_numbers, spending_categories, project_start_date, project_end_date, date_added, organization_type, full_study_sections, award_notice_date, award_amount_range, exclude_subprojects, multi_year_award_flag, multi_pi_only, newly_added_projects_only, sub_project_only, funding_mechanism, covid_response, outcomes_only, arra_type, advanced_text_search, publications_search.

**Top-level request keys from the swagger:** search_id, criteria, include_fields, exclude_fields, offset, limit, sort_field, sort_order, is_initial_search.

Several things that look like filters do not exist as criteria: org_zipcodes, cfda_codes, org_fips, geo and arra_funded.

### fiscal_years
- Applied. [2024] returns 83541; [2023,2024] returns 168673, so multiple years are ORed.
- Strings are coerced: ["2024"] returns 83541.
- Errors:
  - A bare int (`2024`, not a list) returns 400 `"Error converting value 2024 to type 'System.Int16[]'..."`.
  - ["abc"] returns 400 `"Could not convert string to integer: abc..."`.
- [1900] returns 0. [] returns 2984443, meaning all years (as the docs say).

### include_active_projects
- On its own it **filters** to active projects: `{"include_active_projects":true}` returns 87092, and every sampled record had is_active=true with FY 2026.
- With other filters it **widens** them. The result is the union of (fiscal_years AND the other filters) with (active AND the other filters).
- Example: NM with fy2024 plus include_active_projects returns 643. Distribution of (fiscal_year, is_active):

  | (fiscal_year, is_active) | Count |
  |---|---|
  | (2024, False) | 320 |
  | (2024, True) | 7 |
  | (2026, True) | 251 |
  | (2025, True) | 59 |
  | (2023, True) | 3 |
  | (2027, True) | 2 |
  | (2022, True) | 1 |

  The first two rows sum to the base 327, so 316 active records from other years were added.
- `false` acts as a no-op: 2984443.

### pi_names
- Takes a list of `NameCriteria` objects `{any_name, first_name, last_name, middle_name}`. A plain list of strings returns 400 `"Error converting value "Abbott" to type 'Nih.Rptrshared.Core.NameCriteria'"`.
- Matching is case-insensitive **substring** matching:
  - any_name "Abbott" returns 17 and "abbott" returns 17.
  - any_name "Abbo" returns 31, including "Soumya Rahima Benhabbour".
  - last_name "Abbo" returns 27, including Benhabbour.
  - A trailing `*` changes nothing: "Abbo*" returns 27 (last_name) and 31 (any_name).
- any_name is split into tokens and the tokens are ANDed:
  - "Christopher Abbott", "Abbott Christopher", "Christopher C Abbott" and "Chris Abbott" each return 2, all Christopher C Abbott.
  - **Comma forms fail:** "Abbott, Christopher" returns 0, and "ABBOTT, CHRISTOPHER C" (the contact_pi_name format) returns 0. The MCP should strip commas.
- first_name plus last_name are ANDed: (Christopher, Abbott) returns 2 and (Chris, Abbott) returns 2. Adding middle_name "C" still returns 2.
- Single fields: last_name "Abbott" returns 16; first_name "Christopher" returns 728.
- Multiple objects are ORed: [{last_name:Abbott},{last_name:Aalamifar}] returns 18, which is 16 plus 2.

### pi_profile_ids
- [10603393] returns 19 across all years; with base fy it returns 2. Every returned record has Christopher C Abbott.
- String ids are coerced: ["10603393"] returns 19.

### multi_pi_only
- `true` with base fy returns 18092, and sampled records have 2–3 PIs. `false` is a no-op (83541).

### po_names
- Same `NameCriteria` shape and the same substring matching:
  - any_name "EVANS" returns 175.
  - last_name "Evan" returns 183, including "ELYSE MICHELLE LEEVAN".
  - (Jovier, Evans) returns 23, and any_name "Jovier Evans" returns 23.

### org_names
- Case-insensitive **substring** match on org_name, with multiple values ORed.
  - Full name in upper or lower case returns 197.
  - "NEW MEXICO" returns 280, including NEW MEXICO STATE UNIVERSITY LAS CRUCES.
  - "MEXICO HEALTH" returns 200.
  - "*NEW MEXICO*" returns 280; the `*` is harmless.
  - Two names return 564.

### org_names_exact_match
- A list of strings. Matching is **exact** but case-insensitive.
  - The full name returns 197, and in lower case also 197.
  - "UNIVERSITY OF NEW MEXICO" returns 41, all records exactly UNIVERSITY OF NEW MEXICO. The same string in org_names returns 238.

### org_states
- Exact and **case-sensitive** 2-letter codes. "NM" returns 327; "nm", "Nm" and "New Mexico" return 0.
- Values are ORed: ["NM","AZ"] returns 1157, which is 327 plus 830.

### org_cities
- Case-insensitive **prefix** match:
  - "ALBUQUERQUE" returns 276, and "albuquerque" returns 276.
  - "ALBUQ" returns 276.
  - "BUQUERQUE" returns 0.

### org_countries
- Full country name, case-insensitive:
  - "UNITED STATES" returns 82851, and "united states" returns 82851.
  - "CANADA" and "Canada" return 94, with Toronto, Western Ontario and Manitoba in the results.
  - "US" returns 0.

### organization_type (the key is `organization_type`; `org_types` is ignored)
- Exact match on the type name, case-insensitive:
  - "SCHOOLS OF MEDICINE" returns 33321, and in lower case also 33321.
  - "Domestic For-Profits" returns 2866.
  - "MEDICINE" returns 0.
- A **code also matches**, but codes are shared across names. "10" returns 61697 and includes both "SCHOOLS OF MEDICINE" and "Domestic Higher Education". Prefer names.

### dept_types
- Exact match, case-insensitive. "PSYCHIATRY" returns 2075, as does "psychiatry". "PSYCH" returns 0.

### cong_dists
- Exact and case-sensitive. "NM-01" returns 276. "NM-1", "NM01" and "nm-01" all return 0.

### agencies
- A fixed vocabulary of IC abbreviations plus parent-agency names. It is case-insensitive: "nimh" returns 3766, the same as "NIMH".
- **By default it matches the administering IC.**
  - NCI returns 13109; in the first 500 records, 500 have agency_ic_admin=NCI.
  - Other base-fy counts: NIMH 3766, NIGMS 8602, OD 839.
- Parent names that work:

  | Value | Total | Scope |
  |---|---|---|
  | NIH | 79723 | base fy |
  | AHRQ | 497 | base fy; agency_code AHRQ |
  | FDA | 561 | base fy |
  | VA | 2181 | base fy; agency_ic_fundings empty |
  | ALLCDC | 55810 | all years; 560 in fy2024 |
  | HRSA | 22036 | all years; admin abbreviation "DDA" |
  | SAMHSA | 26126 | all years; agency_code is the misspelling "SAMSHA" |
  | ACF | 319 | all years; 0 in fy2024 |

- CDC centers work: NIOSH 7819, NCEZID 1372, NCCDPHP 12341.
- Values returning 0:
  - IC codes: "MH" and "CA".
  - "CDC" with base fy; across all years it returns only 15.
  - "SAMSHA" (the raw agency_code); this shows agencies is not a plain agency_code match.
  - EPA, NSF, USDA, DOD, NASA and XYZ.

### is_agency_admin / is_agency_funding
These only matter alongside `agencies`. With base fy and no agencies, `is_agency_admin:true` returns 83541.

| Flags | OD | NCI |
|---|---|---|
| none (default) | 839 (admin only) | 13109 |
| admin=true | 839 | 13109 |
| funding=true | 2474 | 13266 |
| admin=true, funding=true | 2474 | 13266 |
| admin=false, funding=true | 2444 | 13074 |
| admin=true, funding=false | 839 | 13109 |
| admin=false, funding=false | **83541 (filter dropped)** | **83541** |

What the table means:
- The default is admin-only.
- funding=true returns admin OR funding. For OD, 839 + 2444 − 2474 = 809 overlap.
- admin=false with funding=true returns funding only. Record check: all 500 sampled records had OD in agency_ic_fundings. Examples where the admin IC differs: admin NINDS with fundings [OD], admin FIC with fundings [NICHD, OD, FIC].

### activity_codes
- Case-insensitive: "r01" returns 29700, the same as "R01". Values are ORed: R43 plus R44 returns 1471.
- Each value must be exactly 3 characters, otherwise you get 400 `{"message":"Not a valid request."}`.
- No wildcard: "R0*" returns 0.

### cooperative_agreement_codes
- Found in the spec. ["U54"] returns 2031, identical to activity_codes ["U54"] (2031), and the records are U54.
- ["U"] returns 0. It seems to act as an alias for activity_codes on cooperative-agreement codes; only U54 was tested.

### award_types
- These are the application type codes. All base fy, with record examples:

  | Code | Total | Example records |
  |---|---|---|
  | "1" | 18503 | 1U01..., 1K23... |
  | "2" | 3223 | — |
  | "3" | 5492 | 3R44...S1 |
  | "4" | 1151 | award_type "4N" |
  | "4N" | 1127 | — |
  | "4C" | 24 | — |
  | "5" | 52351 | — |
  | "6" | 80 | — |
  | "7" | 1197 | — |
  | "8" | 27 | — |
  | "9" | 18 | — |

- "4" matches both 4N and 4C: 1127 + 24 = 1151.
- An integer is accepted: `5` returns 52351. "5 " (with a trailing space) returns 0. "New" returns 0.

### funding_mechanism
- Codes are matched against `mechanism_code_dc` and are case-insensitive ("rp" works). Valid codes, all returning 200 with base fy:

  | Code | Total | Records show |
  |---|---|---|
  | RP | 50844 | Non-SBIR/STTR |
  | SB | 1932 | SBIR/STTR |
  | TR | 4024 | Training, Individual |
  | TI | 2052 | Training, Institutional |
  | OR | 9632 | Other Research-Related |
  | RC | 9628 | Research Centers |
  | CO | 13 | Construction Grants |
  | NSRDC | 1309 | R and D Contracts, N01 |
  | SRDC | 86 | N43, N44 |
  | IAA | 104 | Y01 |
  | IM | 2988 | Intramural Research, ZIA/ZID |
  | Other | 929 | — |

- **These 12 codes partition fy2024 exactly:** they sum to 83541.
- `"Other"` matches mechanisms **OT and UK**. Sorted by mechanism_code_dc, the asc first rows are OT and the desc first rows are UK. The docs say Other is OT+UK+CP.
- Codes rejected with 400 `{"message":"Not a valid request."}`: **OT, UK, CP, CT, R, ST, RD, OTH**. OT and UK appear in records but can't be used as filter values; use "Other".
- Full descriptive names also work:
  - "Non-SBIR/STTR" returns 50844.
  - "SBIR/STTR" returns 1932.
  - "Research Centers" returns 9628.
  - "Intramural Research" returns 2988.
  - "Interagency Agreements" returns 104.
  - "Construction Grants" returns 13.
  - "R and D Contracts" returns 1395 (NSRDC plus SRDC).
- "Training, Individual" returns 400 `["Invalid Funding Mechanism"]`, a different error shape. *My inference, untested: the comma breaks it.*

### opportunity_numbers
- Case-insensitive **substring** match:
  - "RFA-MH-18-702" returns 32 across all years, records include R33/R61 MH125126. Lower case also returns 32.
  - "RFA-MH-18" returns 867.
  - "MH-18-702" returns 32, which shows it is a contains match, not prefix-only.
  - "PAR-18-767" with base fy returns 98.

### foa
- **Real; it behaves like an alias of opportunity_numbers.** ["RFA-MH-18-702"] returns 32, and ["RFA-MH-18"] returns 867 with RFA-MH-18-706 records.
- A bare string returns 400 `"...to type 'System.String[]'..."`.

### project_nums
- Case-insensitive pattern match. A trailing `*` wildcard works; a leading one does not.

  | Value | Total | Notes |
  |---|---|---|
  | "5R33MH125126-04" | 1 | — |
  | "R33MH125126" (core) | 3 | -05, -04, 4R33...-03 |
  | "r33mh125126" | 3 | — |
  | "R33MH125126-04" (no type prefix) | 1 | — |
  | "5R33MH125126" | 2 | — |
  | "MH125126" (serial) | 5 | Adds R61 records |
  | "R33MH1251*" | 12 | — |
  | "5R33MH125126*" | 2 | — |
  | "*MH125126" | 0 | — |
  | "U54CA156732" | 9 | Base fy; includes subprojects |
  | "P42ES027725" | 10 | Base fy; 1 parent plus 9 subprojects |

### appl_ids
- Integers; strings are coerced. [10771306, 10915463] returns 2. ["abc"] returns 400. A subproject's appl_id returns just that 1 record.

### project_num_split
- Not in the original task list but **works**. It is one object, and its fields are ANDed:
  - {appl_type_code "5", activity_code "R33", ic_code "MH", serial_num "125126"} returns 2.
  - serial_num "125126" alone returns 15, including K23NS125126.
  - ic_code "MH" with base fy returns 3762.
  - {activity_code R33, support_year "04"} returns 109.
  - suffix_code "S1" returns 4362.
  - appl_type_code "3" returns 5492.
- A list instead of an object returns 400.

### full_study_sections
- A list of objects: {srg_code, sra_designator_code, sra_flex_code, group_code, srg_flex, irg_code, ...}.
  - {srg_code ZMH1, sra_designator_code ERB, sra_flex_code N, group_code "02"} returns 16, all "ZMH1-ERB-N(02)".
  - {srg_code ZMH1} returns 978, and "zmh1" also returns 978.
  - {srg_code ZRG1} returns 15948.
- Problem inputs:
  - {name: ...} returns 400 `["Invalid Name of study section"]`.
  - A list of strings returns 400.
  - {irg_code:"MH"} is ignored (83541).

### sub_project_only / exclude_subprojects
- sub_project_only with base fy returns 11063, all with a non-null subproject_id (a string, e.g. "6891").
- exclude_subprojects returns 72478. The two sum to 83541.
- For P42ES027725 with base fy:
  - exclude_subprojects returns 1, the parent appl 10767853 with subproject_id null.
  - sub_project_only returns 9.
- Both flags together return 0.

### newly_added_projects_only
- On its own it returns 114, all with is_new=true and date_added 2026-11-28T17:03:58 (the latest weekly load).
- With fy2024 it returns 0; with fy[2025,2026] it returns 11.

### multi_year_award_flag
- `true` with base fy returns 1304, all with multiyear_award_flag "Y". `false` is a no-op (83541).

### outcomes_only
- `true` with base fy returns 11807, so it does filter. **What it means is unverified.** I assume it selects projects with outcome or publication data.

### arra_type
- ["Y"] and ["ARRA"] both return 0 across all years. **Valid values unknown.** The record field arra_funded is "Y"/"N", but that field cannot be filtered on.

### date_added, project_start_date, project_end_date, award_notice_date
- Each takes `{from_date, to_date}`. A bare string returns 400 `"...to type 'Nih.Rptrshared.Core.DateRange'"`.
- Both ends are inclusive, compared as datetimes where to_date means T00:00:00.
  - A single-day start-date range `{2021-02-04, 2021-02-04}` returns 15, because those values are midnight.
  - The date_added caveat is in trap 12.
- One-sided ranges work, either by omitting a side or sending "":
  - start-date from_date 2024-06-01 (base fy) returns 11509.
  - start-date to_date 1990-01-01 (base fy) returns 516, with starts in 1986/1975/1981.
  - award_notice_date to_date 2000-01-01 returns 495942, both with the key omitted and with `"from_date":""`.
  - award_notice_date from 2024-09-01 with to "" (base fy) returns 7037.
- Accepted formats: "2024-01-01", "2024-01-01T00:00:00" and "01/01/2024" each return 896 for January 2024.
- Edge cases:
  - "notadate" returns 400 `"Could not convert string to DateTime: notadate..."`.
  - An inverted range returns 0.
  - An empty object `{}` is a no-op.
- Other results: project_end_date in January 2026 returns 1686; award_notice_date on 2024-01-12 returns 222.

### award_amount_range
- Both bounds are required (trap 1).
  - 0–1000 returns 398, including amounts of 0 and 1.
  - 1–1000 returns 281.
  - 1M–2M returns 4237; sorted asc the first is 1000000, desc the first is 2000000.
  - 10M–2147483647 returns 206, and the largest is 366260951.
- A string min with no max is ignored. min > max returns 0.

### covid_response
- Exact codes, case-sensitive. All results are across all years, with a record check on the covid_response field:

  | Code | Total |
  |---|---|
  | Reg-CV | 2508 |
  | CV | 689 |
  | C3 | 375 |
  | C4 | 278 |
  | C5 | 133 |
  | C6 | 523 |
  | All | 4403 (union; individual codes overlap) |

- A record can carry several codes, e.g. ["C5","C4","Reg-CV"].
- Lists are ORed: [C4, C5] returns 410.
- "reg-cv" and "XX" return 400 `{"message":"Not a valid request."}`. A bare string returns 400.
- fy2021 with All returns 1291.

### spending_categories
- Shape: `{"values":[int,...],"match_all":bool}`.
- Record check:
  - [89] with base fy returns 16954; 20 of 20 sampled contain 89.
  - [89,176] with match_all false (or omitted) returns 33123; in 50 sampled, all 50 had at least one code and 15 had both.
  - [89,176] with match_all true returns 11655; all 50 sampled had both.
- Accepted variants:
  - `"Values"` works (16954).
  - `match_all:"true"` as a string works (11655).
  - String ints are coerced: ["89"] returns 16954.
- `"MatchAll"` is ignored, falling back to any-match.
- A bare list returns 400 `"Cannot deserialize the current JSON array ... SpendingCategoriesCriteria"`. Names ("Aging") return 400.
- An empty `values` list is a no-op.

### advanced_text_search
- Shape: `{operator, search_field, search_text}`.
- **operator** is "and", "or" or "advanced", case-insensitive ("AND" works).
  - Anything else returns 400 `["Operator must be one of: AND,OR,ADVANCED."]`.
  - A missing or "" operator means OR.
- **search_field** is "all", "projecttitle", "terms" or "abstracttext", case-insensitive ("ProjectTitle" works).
  - **"phrtext" is rejected**: 400 `["Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT."]`. "project_title" and "foo" give the same error.
  - Comma lists are **ORed across fields**, checked by set comparison on the word "titration": title 5, abstract 111, terms 1; "projecttitle,abstracttext" 111, exactly the union; "all" 112, the union of all three. "calorimeter" confirms it.
  - "all,terms" returns 30, the same as all.
- **Matching:**
  - Whole words only, no stemming: "electroconvuls" returns 0, "electroconvuls*" returns 0, and "titrations" (title) returns 0 while "titration" returns 5.
  - "and" with "electroconvulsive titration" in the title returns 1; "or" returns 8.
  - Quoted phrases work with every operator: "\"electroconvulsive therapy\"" returns 4 under and, or and advanced. The reversed phrase "\"therapy electroconvulsive\"" returns 0.
- **The "advanced" operator** follows boolean syntax:
  - Plain words are ORed: "electroconvulsive therapy" returns 1755.
  - AND returns 1, OR returns 8, and parentheses work: "(electroconvulsive OR titration) AND calorimeter" returns 1, "Isothermal Titration Calorimeter".
  - NOT works: "electroconvulsive NOT titration" returns 3.
  - **"-term" does not negate**: it returns 8, the same as OR.
  - A lowercase "and" acts as AND (returns 1).
  - No wildcard.
- Results for "electroconvulsive" by field (base fy): all 30, terms 28, abstracttext 17, projecttitle 4.

### use_relevance
- Accepted both at the top level and inside criteria.
- It makes no observable difference: with an OR text query (4934 hits) the first 15 appl_ids were identical with and without it, and `meta.sorted_by_relevance` was already true without it.
- Text searches seem to be relevance-ordered by default.
- With no text query, `sorted_by_relevance` is false (83541).
- An explicit `sort_field` overrides relevance: award_amount desc gave identical order with and without use_relevance, even though the meta still says `sorted_by_relevance:true`.

---
## 3. sort_field / sort_order
Tested with NM fy2024 (327 records), limit 6, asc and desc.

**200, echoed in `meta.sort_field`, and record values monotonic in both directions:**
- Numbers: appl_id, award_amount, direct_cost_amt, indirect_cost_amt, total_cost (sorts by agency_ic_fundings total_cost), agency_ic_fundings.total_cost.
- Identifiers and codes: subproject_id (as strings), project_serial_num, core_project_num, activity_code, award_type, mechanism_code_dc, agency_code, cfda_code, cong_dist (NM-01 to NM-03), funding_mechanism.
- Dates: project_start_date, project_end_date, award_notice_date, budget_start, budget_end, date_added.
- Flags: is_active (asc False, desc True), multiyear_award_flag (desc Y,Y,Y,Y,N).
- fiscal_year: checked with fy2020–2024, asc gives 2020 and desc gives 2024.
- Names: contact_pi_name, org_name (asc "ACTOPROBE, LLC", desc "VISIONQUEST BIOMEDICAL INC").
- Dotted paths: principal_investigators.last_name (asc Abbott, desc Zychowski), principal_investigators.full_name (case-insensitive order), program_officers.last_name, agency_ic_admin.abbreviation (asc AHRQ, desc VA), organization.org_state, project_num_split.serial_num.
- PascalCase seems to work: AwardAmount is record-verified in both directions, ProjectStartDate desc is record-verified, and FiscalYear was echoed but not record-checked.

**200 but monotonicity not checkable:** is_new and arra_funded (every sampled value was identical).

**200 but not a real sort:** spending_categories (values not monotonic).

**HTTP 500:** project_num, project_title, organization, project_num_split, principal_investigators, program_officers, agency_ic_admin, agency_ic_fundings, organization_type, geo_lat_lon, opportunity_number, full_study_section, terms, pref_terms, abstract_text, phr_text, spending_categories_desc, covid_response, project_detail_url, org_city, organization.org_city, organization.org_name, organization_type.name, full_study_section.name, pi_name, pi_profile_id, the `.keyword` variants (project_title/opportunity_number/project_num), "project_start_date " (with a trailing space), and an unknown name like "foo_bar".

**Other cases:** sort_field "" returns 200 with the default order.

**sort_order:**
- asc, ASC, desc, DESC and Desc all work.
- An unrecognised value ("descending") or "" is treated as ascending, and the meta echoes the raw string.
- When omitted, the meta shows "ASC".
- The default `meta.sort_field` is null.

**Recommendation:** whitelist sort fields in the MCP, because a bad value returns a 500.

---
## 4. Pagination
Query: fy2024, total 83541.

| offset | limit | Result |
|---|---|---|
| 14999 | 500 | 200, 1 result (truncated at 15000) |
| 14501 | 500 | 200, 499 results |
| 14500 | 500 | 200, 500 results |
| 10000 | 500 | 200, 500 results |
| 15000 | 1 | 400 `{"message":"Requested limit exceeded. Maximum offset is 14,999."}` |
| 0 | 0 | 200, 0 results; meta.limit 0, total still reported (cheap count) |
| 0 | -1 | 200, 0 results |
| -1 | 10 | **500** |
| 0 | 1.5 | 400 `"Input string '1.5' is not a valid integer. Path 'limit'"` |
| "10" | "5" | 200; strings are coerced |
| omitted | omitted | 200; offset 0, limit 50 by default |
| any | 501 | 400 `{"message":"System doesn't support limit value greater than 500. Please reduce your limit value."}` |

**Latency at deep offsets with small limits** (one trial each, possibly affected by the other agent probing at the same time):

| offset | limit | Time |
|---|---|---|
| 100 | 1 | 0.7 s |
| 1000 | 1 | 1.5 s |
| 5000 | 1 | 1.6 s |
| 9999 | 100 | 4.5 s |
| 9999 | 10 | 17.9 s |
| 9999 | 1 | **164.6 s** |
| 14999 | 1 | **over 200 s, timed out** (also timed out at 90 s in an earlier run, as did 14999/2) |

So for deep pages, use limit 500 and set generous client timeouts.

**search_id reuse:** `{"search_id":"<meta.search_id>","offset":2,"limit":2}` paged correctly (total 327). The docs say not to send criteria together with search_id; when both are sent, search_id wins.

---
## 5. include_fields / exclude_fields
Each name was requested alone against appl 10771306.

- **All 46 top-level keys work** with straightforward PascalCase conversion. Each returns exactly its snake_case key, and null values still come back as keys, e.g. SubprojectId and CovidResponse.
- The working names:

  ApplId, SubprojectId, FiscalYear, ProjectNum, ProjectSerialNum, Organization, AwardType, ActivityCode, AwardAmount, IsActive, ProjectNumSplit, PrincipalInvestigators, ContactPiName, ProgramOfficers, AgencyIcAdmin, AgencyIcFundings, CongDist, SpendingCategories, ProjectStartDate, ProjectEndDate, OrganizationType, GeoLatLon, OpportunityNumber, FullStudySection, AwardNoticeDate, IsNew, MechanismCodeDc, CoreProjectNum, Terms, PrefTerms, AbstractText, ProjectTitle, PhrText, SpendingCategoriesDesc, AgencyCode, CovidResponse, ArraFunded, BudgetStart, BudgetEnd, CfdaCode, FundingMechanism, DirectCostAmt, IndirectCostAmt, ProjectDetailUrl, DateAdded, MultiyearAwardFlag

  Note "MultiyearAwardFlag": "multiyear" is one word, while the criteria key is multi_year_award_flag. Note also "SubprojectId" and "AgencyIcAdmin".
- **Names are case-sensitive.** These return empty `{}`: applId, appl_id, APPLID, Applid, SubProjectId, SubprojectID, AgencyICAdmin, AgencyICFundings, CFDACode.
- Other names that return nothing: ICAdmin, Pi, PiNames, OrgName, OrgCity, OrgState (the docs' own example), OrganizationName, GeoLatLong, Covid, ProjectNumber, Organization.OrgName, organization.org_name.
- **Nested sub-fields cannot be selected.** Request `Organization` and get the whole object.
- A string instead of a list returns 400.
- **exclude_fields:** PascalCase works, snake_case is ignored (trap 8). If both are given, exclude wins: include [ApplId, ProjectTitle, AbstractText] with exclude [AbstractText] returns appl_id and project_title.

---
## 6. Record field formats

**Dates.** project_start_date, project_end_date, award_notice_date, budget_start, budget_end and date_added are ISO strings with no timezone, like "2024-02-01T00:00:00". date_added carries a real time, e.g. "2024-02-03T16:18:44"; the others are midnight. Any of them can be null.

**Strings with internal delimiters:**
- `terms`: one string of angle-bracketed terms, "<Adverse effects><Age><Ammon Horn>...".
- `pref_terms`: semicolons with no space, "Adverse effects;Age;Anatomy;...".
- `spending_categories_desc`: "; " separated (semicolon and space), "Aging; Behavioral and Social Science; ...".
- `spending_categories`: a list of ints, e.g. [31,89,118,...], or null (VA and covid samples).

**Identifiers and codes:**
- `appl_id` int; `subproject_id` string or null; `fiscal_year` int.
- `award_type` string: "5", "4N", or null for contracts.
- `activity_code` string; `cong_dist` "NM-01" or null.
- `mechanism_code_dc` short code; `funding_mechanism` descriptive text such as "Non-SBIR/STTR".
- `agency_code`: "NIH", "ALLCDC", "AHRQ", "FDA", "VA", "HRSA", or "SAMSHA" (sic).
- `cfda_code`: "93.242" or null. `opportunity_number`: string or null.
- `core_project_num`: e.g. "R33MH125126"; for contracts it is a truncated "27320160000".
- `covid_response`: null or a list of strings.

**Flags:**
- `is_active` and `is_new` are JSON booleans.
- `arra_funded` and `multiyear_award_flag` are "Y"/"N" strings.

**Amounts:**
- `award_amount`, `direct_cost_amt` and `indirect_cost_amt` are ints or null. VA records have award_amount null.
- `agency_ic_fundings[].total_cost`, `direct_cost_ic` and `indirect_cost_ic` are floats (688629.0) or null.

**Nested objects:**
- `project_detail_url`: "https://reporter.nih.gov/project-details/<appl_id>".
- `geo_lat_lon`: {"lon": -106.617544, "lat": 35.090968}, or null (intramural).
- `full_study_section`: {srg_code, srg_flex, sra_designator_code, sra_flex_code, group_code, name}, e.g. name "ZMH1-ERB-N(02)". VA example: "Career Development Program - Panel II[RRD9]". CSR example: "Special Emphasis Panel[ZRG1-HDM-J(04)]". For contracts and intramural, all fields are null inside a present object.
- `organization`:
  - {org_name, city:null, country:null, org_city, org_country, org_state, org_state_name:null, dept_type, fips_country_code:null, org_duns:[..], org_ueis:[..], primary_duns, primary_uei, org_fips:"US", org_ipf_code:"10021612", org_zipcode:"871310001", external_org_id:int}.
  - The zipcode is a 9-digit string with no dash (sometimes 5 digits, e.g. "10016").
  - Letter case is inconsistent ("Rockville" vs "ALBUQUERQUE").
- `organization_type`: {name, code, is_other}. Intramural: {"name":"Unavailable","code":null}.
- `project_num_split`: {appl_type_code, activity_code, ic_code, serial_num, support_year, full_support_year, suffix_code}, e.g. full_support_year "10S1" and suffix_code "S1". Null for contracts.
- `principal_investigators[]`: {profile_id, first_name, middle_name, last_name, is_contact_pi, full_name, title}. full_name may contain double spaces, e.g. "Zied  Abdullaev".
- `program_officers[]`: {first_name, middle_name, last_name, full_name}, possibly an empty list.
- `contact_pi_name`: "LAST, FIRST M", sometimes with a trailing space.
- `agency_ic_admin`: {code:"MH", abbreviation:"NIMH", name, admin_org_id, admin_funding_url:""}.
- `agency_ic_fundings[]`: {fy, code, name, abbreviation, total_cost, direct_cost_ic, indirect_cost_ic}. VA records have null; one CDC record had an empty list.

**Null patterns by record type:**

| Type | Null fields |
|---|---|
| VA | award_amount, agency_ic_fundings, spending_categories |
| Contracts | award_type, project_num_split, opportunity_number, award_notice_date, budget dates, cfda_code, phr_text |
| Intramural | org_city, org_state, zip, duns, start/end dates, geo_lat_lon, cong_dist |

**Response envelope:** `{"meta":{search_id,total,offset,limit,sort_field,sort_order,sorted_by_relevance,properties:{URL}},"results":[...]}`.

---
## 7. Errors and headers

**Every response is `Content-Type: application/json; charset=utf-8`. Bodies come in two shapes:**

**(a) A JSON array of strings, with HTML entities escaped** (`&#39;` and `&quot;`). The client should HTML-unescape these. Seen for:
- Deserialisation errors.
- `["A non-empty request body is required."]`
- `["SearchId or search criteria is required."]`, returned when criteria is missing or null.
- Malformed JSON: `["Invalid character after parsing property name..."]`
- `["Invalid Funding Mechanism"]`
- `["Field value must be one of: All,PROJECTTITLE,TERMS,ABSTRACTTEXT."]`
- `["Operator must be one of: AND,OR,ADVANCED."]`
- `["Invalid Name of study section"]`

**(b) An object `{"message":"..."}`.** Seen for:
- Limit over 500 and offset over 14999 (400s).
- `"Not a valid request."` (400), for a bad activity code length, a bad funding_mechanism or covid code.
- Every 500: `{"message":"An unexpected error occurred while processing your request. Please try again later. If the problem persists, contact support."}`. Causes seen: an unsortable sort_field, offset -1, max_amount over int32, a bogus search_id.

**Other HTTP behaviour:** GET on the endpoint returns 405.

**Rate-limit headers** appear on 200 and 400 responses: `X-Rate-Limit-Limit: 1m`, `X-Rate-Limit-Remaining` (values 197, 194, 193, 192 seen), and `X-Rate-Limit-Reset` (ISO timestamp, e.g. 2026-12-04T21:08:58.5445638Z).
- **Unverified:** a ceiling of about 200 per minute, inferred only from Remaining=197.
- Remaining dropped faster than my own calls, which suggests the quota is shared per IP with the concurrent agent (an inference).
- No 429 and no Retry-After were seen.

**Other headers:** AWSALB cookie, Strict-Transport-Security, Content-Security-Policy, X-Frame-Options, X-XSS-Protection, X-Content-Type-Options, api-supported-versions: 2.0. 4xx/5xx responses add Cache-Control no-cache,no-store.

**Official policy (docs page):** no more than 1 request per second; large jobs on weekends or 9 PM–5 AM EST; IPs that don't comply may be blocked.

---
## 8. Where the docs disagree with observed behaviour
- The docs say the AND operator is the default; observed default is **OR**.
- The docs give include_fields examples "OrgName", "OrgCity" and so on; **these return nothing**.
- The docs say first, last and any name are "wildcard enabled"; observed behaviour is a substring match on each token.
- The docs show award_amount_range with both bounds and never say a single bound is ignored; observed, a single bound is **ignored**.
- The docs list no `phrtext` search field; observed, it is rejected with 400.
- The docs say not to send criteria with search_id; observed, search_id silently wins.
- The docs say offset doesn't support negatives; observed, offset -1 returns **500**, not 400.
- The docs say "Other" means UK+OT+CP; observed, it covers OT and UK (CP was not seen in fy2024 data), and "CP" by itself returns 400.

[^projects-endpoint]: Live NIH RePORTER /v2/projects/search endpoint
[^swagger]: RePORTER v2 OpenAPI spec, as fetched
