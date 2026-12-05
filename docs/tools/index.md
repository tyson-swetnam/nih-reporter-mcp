# Tools

* [search_awards](search-awards.md) - Search NIH RePORTER for funded research projects; each result is one project-year record.
* [summarize_awards](summarize-awards.md) - Aggregate funding statistics for a project search: totals, mean and median award, unique counts and breakdowns by up to five dimensions.
* [get_project](get-project.md) - Full details for one project: the most recent fiscal-year record, its funding history, and optionally subprojects and linked publications.
* [search_pis](search-pis.md) - Find principal investigators and summarize each one's funding portfolio, grouped by NIH PI profile ID.
* [get_publications](get-publications.md) - PubMed publications linked to NIH-funded projects, by core project number, project number, appl_id or PMID, enriched from PubMed and iCite.

# Shared reference

* [Conventions shared by all tools](conventions.md) - Annotations, result format, strict inputs, errors, retries, project record shapes and pagination common to every tool.
* [Project search criteria](project-criteria.md) - The criteria object shared by search_awards and summarize_awards: every filter, its constraints and how the server translates it for RePORTER.

# Resources and prompts

* [Resources](resources.md) - The two MCP resources the server exposes: the search guide (Markdown) and the reference code lists (JSON).
* [Prompts](prompts.md) - The three MCP prompt templates for investigator portfolios, institution funding overviews and research topic landscapes.
