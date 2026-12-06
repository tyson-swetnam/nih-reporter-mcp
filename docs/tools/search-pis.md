---
type: MCP Tool
title: "search_pis"
description: "Find principal investigators and summarize each one's funding portfolio, grouped by NIH PI profile ID."
resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/search-pis.js
tags: [tools, investigators, people]
generated: { by: "claude-code/claude-opus-5-5", at: "2026-12-05T15:11:33Z" }
sources:
  - id: tool-source
    resource: https://github.com/tyson-swetnam/nih-reporter-mcp/blob/main/src/tools/search-pis.js
    title: "src/tools/search-pis.js (name matching and grouping)"
  - id: api-notes
    resource: /API_NOTES.md
    title: "NIH RePORTER, PubMed and iCite: API behavior notes"
---

Find principal investigators and summarize each one's funding portfolio. RePORTER has no investigator endpoint[^api-notes], so this tool searches projects by PI and groups the returned project-year records by PI profile ID.

## Input

Give at least one of `pi_name` or `pi_profile_id`. If you give both, both filters apply.

| Parameter | Type | Default | Constraints / description |
|---|---|---|---|
| `pi_name` | string | | 1 to 200 chars; must contain a letter or digit. `"First Last"`, `"Last, First"` or a last name. Only the first comma splits last from first name (`"Smith, John, Jr"` → last `Smith`, first `John`, middle `Jr`). Case-insensitive; each word is a substring match (see [Name matching](project-criteria.md#name-matching)). |
| `pi_profile_id` | int | | Positive. NIH PI profile ID (exact). |
| `organization` | string | | Organization name; every word must appear (sent as `org_names`). |
| `org_states` | string[] | | ≥ 1 item; 2-letter codes, uppercased. |
| `fiscal_years` | int[] | | 1 to 50; each 1985 to 2100. |
| `max_records` | int | 500 | 1 to 2000. Most project-year records to scan, 500 per request. Raise it for prolific investigators or common names. |
| `include_projects` | boolean | `false` | Add each investigator's projects: one summary record per core project, from the latest fiscal year (a parent award is preferred over a subproject from the same year). |

## Behavior

- It pages through matching project records, newest applications first (sorted by `appl_id`), 500 per request, until it reaches `max_records` or the end of the matches. Subprojects are included.
- From each record it keeps only the PIs who match the query. Co-PIs who don't match the name are not listed.[^tool-source]
  - A `"Last, First"` query is checked against the last and first names.
  - Any other query requires every word to appear in the PI's name.
  - With `pi_profile_id`, only that profile is kept.
- PIs are grouped by `profile_id`, so different people with similar names stay separate. A PI with no profile ID is grouped by name.
- `total_award_amount` adds up the **full** `award_amount` of each record the PI is on. A multi-PI award counts in full for each PI. A subproject's amount is skipped if the same PI also holds the parent award for that core project and year.
- Investigators are sorted by `project_count`, then `total_award_amount`, both descending.
- When `complete` is `false`, the counts and totals cover only the scanned records (the newest by application ID).

## Output

| Field | Contents |
|---|---|
| `meta` | `matching_project_records`, `scanned_project_records`, `complete`, `investigators` (count), `note?` |
| `request` | The `criteria` sent to RePORTER |
| `investigators[]` | `profile_id` (int \| null), `name`, `titles[]`, `organizations[]`, `fiscal_years[]` (ascending), `project_count` (project-year records), `core_projects[]`, `contact_pi_on` (records where they are contact PI), `total_award_amount`, `projects[]` (only with `include_projects`) |

## Examples

```json
{ "pi_name": "Abbott, Christopher", "org_states": ["NM"] }
```

```json
{ "pi_profile_id": 10603393, "include_projects": true, "max_records": 1000 }
```

[^api-notes]: NIH RePORTER, PubMed and iCite: API behavior notes
[^tool-source]: src/tools/search-pis.js (name matching and grouping)
