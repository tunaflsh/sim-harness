---
trigger: model_decision
description: "Apply when .sim/config.json is present and invoking /teamwork, /boost, or define_subagent."
---

# SIM Subagent Boundary

Built-in `/teamwork` and `/boost` subagents run as subagents (even when using internal coordinators) without `sim-harness_mcp` tools, so the parent agent owns the SIM boundary:

1. **For `/teamwork` and `/boost`:** Call `summary` before starting and inspect relevant `P#` entries with `find` if needed. In the handoff context or interview, pass relevant `P#` entries, require clean linear code commits (no merge commits or uncommitted code edits), and state explicitly that the subagent must never run `promote`, `archive`, or `consolidate` or edit `<skills_dir>/` (leave SIM recording/promotion to the parent, or at most `queue` without promoting).
2. **On completion:** Call `summary` with `include_queue: true` first to review any pending `Q#` entries, then `promote` them or `queue` and `promote` any outcome qualifying under **SIM instruction 2** (using `backfill: true` only when there are no code changes), and run `check_tools` if scripts in `tools_dir` or drafts in `.sim/skill-drafts/` changed.
3. **For `define_subagent`:** Pass `EnableMCPTools: true` so the subagent can call `summary` and `queue` directly without promoting. Once ephemeral worker or selector subagents finish and their work is landed or dismissed, terminate them via `manage_subagents` with `kill` so idle subagents do not accumulate.
