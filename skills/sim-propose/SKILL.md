---
name: sim-propose
description: Run a parallel multi-worktree proposal workflow with locked Mock E2E acceptance criteria, full-context Proposal design, parallel workers, and pull-by-Selector promotion using SIM tools. Use when comparing multiple implementation approaches in isolated Git worktrees.
---

# /sim-propose

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Pull context, baseline, and lock acceptance criteria:** Call `summary` and use `find` for relevant prior `P#` problems. On the clean primary worktree, build or run a minimal failing Mock E2E or verification command (`eval_cmd`) reproducing the target failure on `HEAD`, and lock the `goal`, `criteria`, and observed `baseline` failure before designing options.
2. **Propose distinct options:** Using the full session context and prior `P#` findings as Proposer, design 2–5 genuinely different approaches (default 3) against the locked criteria without pre-committing to a winner.
3. **Prepare isolated worktrees:** From the primary worktree, run `propose` with `action: "prepare"` and pass `count`, `slug`, `goal`, `criteria`, `baseline`, `eval_cmd`, and optional `setup_cmd`. This locks the spec in `.sim/proposals.json`, creates clean linked Git worktrees, and prints the dispatch plan.
4. **Dispatch parallel workers:** Assign one slot and approach to each worker with its `worktree`, `branch`, locked `goal`, `criteria`, `eval_cmd`, and optional `setup_cmd`. Every worker must:
   - Edit only its assigned worktree and never modify the primary worktree or sibling slots.
   - Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.
   - Verify locally, create linear non-merge commits, and call `queue` omitting `observed` and `verdict`.
   - Never call `promote`, `archive`, `consolidate`, or `propose`.
5. **Delegate selection via `/sim-select`:** Follow `/sim-select` to check readiness via `propose` with `action: "status"` and spawn a fresh read-only Selector subagent with a 1-line batch pointer so the Selector pulls `summary` and `propose` with `action: "select"` directly with zero prompt round trip.
6. **Land and close the batch:** Execute the Selector's verdict via `promote` using a self-contained `observed` outcome free of transient `Q#` IDs for the winner, discard losers via `promote` with `dismiss: true` or record instructive failures with `verdict: "falsified"`, and run `propose` with `action: "cleanup"` to remove any orphaned worktrees and close finished batches.
