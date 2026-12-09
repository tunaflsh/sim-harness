<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Queue problems with non-obvious root causes and recurring regressions via `queue`. Skip routine fixes, features, and refactors.
3. Check existing skills and `tools/` before writing a helper script. Draft new or updated tool skills in `.sim/skill-drafts/<stem>.md` with `name` and `description` frontmatter matching the script stem or tool dir name.
4. Subagents and workers (including internal coordinators) must not edit `.agents/skills/` or run `promote`, `archive`, or `consolidate`. Solo agents commit code first (unless `backfill: true`), call `queue` with existing `id: "P#"` (or `name` if new), `observed`, and `verdict`, then call `promote` with the returned `Q#` directly (no `summary` with `include_queue: true` or manual `.sim/ledger.json` commit needed; `promote` auto-commits it in tracked mode). Top-level coordinators review worker queues via `summary` with `include_queue: true` before calling `promote`. Only solo agents or top-level coordinators promote finalized skill drafts before committing tool scripts.
<!-- SIM:END -->
