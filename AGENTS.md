<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Queue problems with non-obvious root causes and recurring regressions via `queue`. Skip routine fixes, features, and refactors.
3. Subagents and workers (including internal coordinators) must not run `promote`, `archive`, or `consolidate`. Only the top-level coordinator or a solo agent reviews pending entries via `summary` with `include_queue: true` and accepts or dismisses them via `promote`.
<!-- SIM:END -->
