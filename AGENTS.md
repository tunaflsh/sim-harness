<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Queue problems with non-obvious root causes and recurring regressions via `queue`. Skip routine fixes, features, and refactors.
3. Workers must not run `promote`, `archive`, or `consolidate`. Coordinators and solo agents review pending entries via `summary` with `include_queue: true` and accept or dismiss them via `promote`.
<!-- SIM:END -->
