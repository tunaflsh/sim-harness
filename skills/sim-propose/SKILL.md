---
name: sim-propose
description: Run a parallel multi-worktree proposal workflow with a locked goal and Mock E2E baseline, full-context Proposal design, parallel workers, and pull-by-Selector selection using SIM tools. Use when comparing multiple implementation approaches in isolated Git worktrees.
---

# /sim-propose

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Pull context, baseline, and lock goal:** Call `summary` and use `find` for relevant prior `P#` problems. On the clean primary worktree, build or run a minimal failing Mock E2E or verification command (`eval_cmd`) reproducing the target failure on `HEAD`, and formulate a clear `goal` (including constraints) and `baseline` failure before designing options.
2. **Propose distinct options:** Using the full session context and prior `P#` findings as Proposer, design 2–5 genuinely different approaches (default 3) against `goal` without pre-committing to a winner.
3. **Prepare isolated worktrees:** From the primary worktree, run `propose` passing `goal` and optional `count`, `eval_cmd`, `baseline`, and `setup_cmd`. Worktree placement is host-local and untracked: `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` default, placing slots in `.sim/worktrees/b#-#` in-repo or `<root>/sim-<project>-<hash>/b#-#` under external mounts and `<tmpdir>`. This locks the spec in `.sim/proposals.json`, creates clean linked Git worktrees, and prints the dispatch plan.
4. **Dispatch parallel workers:** Assign one slot and approach to each worker with its `worktree`, `branch`, `goal`, `eval_cmd`, and optional `setup_cmd`. Every worker must:
   - Edit only its assigned worktree and never modify the primary worktree or sibling slots.
   - Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.
   - Verify locally, create linear non-merge commits, and call `record` omitting `promote`, `observed`, and `verdict` to stage `Q#` cleanly.
   - Never edit `<skills_dir>/` directly (draft skill updates in `.sim/skill-drafts/<name>.md`), never pass `promote: true` or `dismiss: true` on `record` or `check_tools`, and never call `select`, `archive`, `consolidate`, or `propose`.
5. **Delegate selection via `/sim-select`:** Follow `/sim-select` to spawn a fresh Selector subagent with a 1-line batch pointer; the Selector pulls `summary` and `propose` status directly and calls `select` to promote the winner (or dismiss all) and clean up the batch automatically.
