---
trigger: model_decision
description: "Apply when .sim/config.json is present and invoking /teamwork, /boost, or define_subagent."
---

# SIM Subagent Boundary

Built-in `/teamwork` and `/boost` subagents run as subagents (even when using internal coordinators) without `sim-harness_mcp` tools, so the parent agent owns the SIM boundary:

1. **For `/teamwork` and `/boost`:** Call `summary` before starting and inspect relevant `P#` entries with `find` if needed. In the handoff context or interview, pass relevant `P#` entries, require clean linear code commits, and state the worker boundary explicitly: subagents must never edit `<skills_dir>/`, pass `promote: true` or `dismiss: true` on `record` or `check_tools`, or run `archive` or `consolidate`. Leave ledger recording and skill publication to the parent, or stage via `record` without `promote` and draft skills in `.sim/skill-drafts/<name>.md`.
2. **On completion:** Call `summary` with `include_queue: true` first to review any pending `Q#` entries, then accept or dismiss them via `record`, or record qualifying outcomes directly in 1 step via `record` with `promote: true` using `backfill: true` only when there are no code changes. Run `check_tools` if scripts in `tools_dir`, skills in `<skills_dir>/`, or worker drafts in `.sim/skill-drafts/` changed, passing `promote: true` or `dismiss: true` with `skill` to finalize worker drafts.
3. **For `define_subagent`:** Pass `EnableMCPTools: true` so the subagent can call `summary` and stage via `record` without `promote`. Once ephemeral worker or selector subagents finish and their work is landed or dismissed, terminate them via `manage_subagents` with `kill` so idle subagents do not accumulate.
