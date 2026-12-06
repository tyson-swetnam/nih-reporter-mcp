# Documentation history

## 2026-12-05

* **Creation**: Converted `docs/` into an OKF v0.3 bundle. Every current page now has OKF frontmatter (`type`, `title`, `description`, `tags`, `generated`, `sources`), and per-claim footnotes cite those sources. Archived 1.x pages carry `type`, `title`, `description`, `tags`, `status`, `superseded_by` and `sources` only.
* **Update**: Corrected several footnote attributions to cite the source file that actually holds each fact.
* **Update**: Split the [tool reference](TOOLS.md) into one concept per tool under [tools](tools/index.md), plus [conventions](tools/conventions.md), [project search criteria](tools/project-criteria.md), [resources](tools/resources.md) and [prompts](tools/prompts.md). `TOOLS.md` is now an overview.
* **Update**: Moved the client configuration guide to [guides/client-configuration.md](guides/client-configuration.md). A deprecated page at the old path points to it.
* **Creation**: Added [Getting started](guides/getting-started.md), copied from the README quick start.
* **Deprecation**: Marked the [1.x documentation](archive/v1/index.md) `status: deprecated`, each with `superseded_by` pointing to its current replacement.

## 2026-12-04

* **Creation**: Added the [API behavior notes](API_NOTES.md) and the [research reports](research/index.md) from live probes of the RePORTER, PubMed and iCite APIs, and archived the 1.x documentation.
