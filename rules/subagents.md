---
trigger: model_decision
description: "Apply in a SIM-enabled repository (.sim/config.json present) when invoking /teamwork, /boost, or define_subagent."
---

# SIM Subagent Boundary

Built-in `/teamwork` and `/boost` subagents do not receive `sim-harness_mcp` tools and execute a closed task spec, so the parent agent closes the gap on their behalf:

1. **For `/teamwork` and `/boost`:** Ensure `summary` has been called before starting, pass any relevant prior `P#` findings (via `find` if needed) in the handoff context or interview, and require clean linear Git commits (no merge commits, not loose uncommitted edits). When the run finishes, `queue` and `promote` (accept or dismiss) any outcome qualifying under **SIM instruction 2** (using `backfill: true` only if there are no code changes), and run `check_tools` if scripts in `tools_dir` changed.
2. **For `define_subagent`:** Pass `EnableMCPTools: true` if the subagent should follow SIM instructions (`summary` and `queue`) directly.
