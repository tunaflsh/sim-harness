---
trigger: model_decision
description: "Apply when .sim/config.json is present and invoking /teamwork, /boost, or define_subagent."
---

# SIM Subagent Boundary

Built-in `/teamwork` and `/boost` subagents do not receive `sim-harness_mcp` tools and execute a closed task spec, so the parent agent closes the gap on their behalf:

1. **For `/teamwork` and `/boost`:** Call `summary` before starting, inspect relevant `P#` entries with `find` if needed, pass them in handoff context or interview, and require clean linear Git commits rather than merge commits or uncommitted edits. When the run finishes, `queue` and `promote` any outcome qualifying under **SIM instruction 2** — passing `backfill: true` only when there are no code changes — and run `check_tools` if scripts in `tools_dir` changed.
2. **For `define_subagent`:** Pass `EnableMCPTools: true` so the subagent can call `summary` and `queue` directly.
