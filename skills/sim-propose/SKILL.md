---
name: sim-propose
description: Run a parallel multi-worktree proposal workflow with Mock E2E verification, unbiased candidate exploration, and Selector promotion using SIM tools. Use when comparing multiple implementation approaches in isolated Git worktrees.
---

# /sim-propose

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Pull context and baseline:** Call `summary` and use `find` for relevant prior `P#` problems. On the clean primary worktree, build or run a minimal failing Mock E2E or verification command that reproduces the target failure on `HEAD`.
2. **Propose distinct options:** Acting as an unbiased Proposer, design 2–5 genuinely different approaches (default 3) grounded in prior `P#` findings without pre-committing to a winner.
3. **Prepare isolated worktrees:** From the primary worktree, run `propose` with `action: "prepare"` and pass `count`, `slug`, `eval_cmd`, and optional `setup_cmd`. This records a transient batch in `.sim/proposals.json`, creates clean linked Git worktrees, and prints the dispatch plan.
4. **Dispatch parallel workers:** Assign one slot and approach to each worker with its `worktree`, `branch`, `eval_cmd`, and optional `setup_cmd`. Every worker must:
   - Edit only its assigned worktree and never modify the primary worktree or sibling slots.
   - Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.
   - Verify locally, create linear non-merge commits, and call `queue` omitting `observed` and `verdict`.
   - Never call `promote`, `archive`, `consolidate`, or `propose`.
5. **Select and land:** Run `propose` with `action: "status"` to inspect live Git cleanliness, commit linearity, dependency isolation, and pending `Q#` entries side by side. Inspect details via `summary` with `include_queue: true` or `find` by ID, then evaluate every ready candidate against the same verification criteria:
   - Accept the winner via `promote` with the final `verdict` and a self-contained `observed` outcome that never references transient `Q#` IDs.
   - Discard losing candidates via `promote` with `dismiss: true`, or record instructive failed approaches via `promote` with `verdict: "falsified"`.
6. **Close the batch:** Run `propose` with `action: "cleanup"` to remove any orphaned crashed-worker worktrees or branches and clear finished batches from `.sim/proposals.json`.
