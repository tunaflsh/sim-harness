---
name: sim-select
description: Spawn a fresh Selector subagent that pulls proposal batch status directly without conversation history or prompt round trips and calls select to promote one winner or dismiss all and clean up. Use when evaluating a completed proposal batch.
---

# /sim-select

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Optional readiness check:** Run `propose` with `status: true` if you want to confirm workers finished before selecting; resolve any dirty, unqueued, or merge-commit slots first if needed.
2. **Spawn a fresh Selector with a 1-line pointer:** Do not copy-paste diffs, `goal`, conversation history, or Proposer rationales into the handoff. Invoke the bundled `sim-selector` subagent if available, or launch a fresh subagent, with only:
   `Evaluate proposal batch <B#> in <cwd>: call summary and propose with status: true for <B#>, inspect candidates via find, git diff, and eval_cmd, then call select to promote one winner (with a self-contained observed outcome free of Q# IDs) or dismiss_all: true.`
3. **Report outcome:** Once the Selector finishes `select`—which promotes the winner, groups the winner and any instructive `falsified` candidates onto one shared `P#`, dismisses remaining candidates, and cleans up all batch worktrees—terminate finished ephemeral batch worker and selector subagents if your harness provides a subagent cleanup tool, verify `git status` if needed, and report the result.
