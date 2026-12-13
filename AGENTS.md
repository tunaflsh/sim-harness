<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Queue problems with non-obvious root causes and recurring regressions via `queue`. Skip routine fixes, features, and refactors.
3. Check existing skills and `tools/` before adding tooling; match the repo's runtime model such as in-process commands, live client APIs, helper mods, or scripts. Draft tool or standalone skills in `.sim/skill-drafts/<name>.md` with matching `name` and `description` frontmatter.
4. Subagents, workers, and internal coordinators must not edit `.agents/skills/` or run `promote`, `archive`, or `consolidate`. Solo agents commit code first unless `backfill: true`, call `queue` with existing `id: "P#"` or `name` if new, `observed`, and `verdict`, then call `promote` with the returned `Q#` directly; `promote` auto-commits `.sim/ledger.json` in tracked mode so no extra `summary` or manual ledger commit is needed. Top-level coordinators review worker queues via `summary` with `include_queue: true` before calling `promote`. Only solo agents or top-level coordinators promote finalized skill drafts via `promote` before committing tools.
<!-- SIM:END -->
