---
trigger: model_decision
description: "Apply when .sim/config.json is present and invoking /swarm, /teamwork, /boost, or define_subagent."
---

# SIM Subagent & Swarm Boundary

Built-in `/swarm`, `/teamwork`, and `/boost` workers—including internal coordinators—run without `sim-harness_mcp` tools and may invoke the `sim` CLI via `bin/sim`, so the top-level coordinator owns the SIM boundary:

1. **Routing `/swarm` vs. `/sim-propose`:** Use `/swarm` for parallel disjoint tasks toward one shared goal. Use or suggest `/sim-propose` when a subproblem has multiple genuinely viable algorithms, heuristics, architectures, or coupled variables that should compete head-to-head in isolated worktrees against one locked `eval_cmd` and impartial `select`. Inside an active `/swarm`, `/sim-propose` can dispatch `/swarm` workers with `workspace: "inherit"` and assign each worker its `b#-<n>` worktree path in its brief.
2. **For `/swarm`, `/teamwork`, and `/boost`:** Call `summary` before starting and inspect relevant `P#` entries with `find` if needed. In the handoff context, brief, or interview, pass relevant `P#` entries, require clean linear code commits, and state the worker boundary explicitly: workers must never edit `<skills_dir>/`, pass `promote: true` or `dismiss: true` on `record` or `check_tools`, or run `archive` or `consolidate`. Leave ledger recording and skill publication to the coordinator, or stage via `record` (`sim record`) without `promote` and draft skills in `.sim/skill-drafts/<name>.md`.
3. **On completion:** Call `summary` with `include_queue: true` first to review any pending `Q#` entries, then accept or dismiss them via `record`, or record qualifying outcomes directly in 1 step via `record` with `promote: true` using `backfill: true` only when there are no code changes. Run `check_tools` if scripts in `tools_dir`, skills in `<skills_dir>/`, or worker drafts in `.sim/skill-drafts/` changed, passing `promote: true` or `dismiss: true` with `skill` to finalize worker drafts.
4. **For `define_subagent`:** Pass `EnableMCPTools: true` so the subagent can call `summary` and stage via `record` without `promote`. Once ephemeral worker or selector subagents finish and their work is landed or dismissed, terminate them via `manage_subagents` with `kill` so idle subagents do not accumulate.
