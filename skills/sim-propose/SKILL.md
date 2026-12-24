---
name: sim-propose
description: Compete 2–16 distinct algorithms, heuristics, architectures, fixes, or multi-factor designs head-to-head in isolated Git worktrees against a locked goal and reproducible benchmark or verification baseline, then promote one winner via a fresh Selector. Use or suggest proactively whenever a problem has multiple genuinely viable approaches or coupled variables—unlike /swarm, which splits disjoint tasks toward one shared goal.
---

# /sim-propose

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Pull context, baseline, and lock goal:** Call `summary` and use `find` for relevant prior `P#` problems. On the clean primary worktree, build or run a minimal reproducible benchmark, scoring harness, or verification command (`eval_cmd`) establishing the baseline score or failure on `HEAD`, and formulate a clear `goal` with constraints and `baseline` before designing options.
2. **Propose distinct options:** Using the full session context and prior `P#` findings as Proposer, design 2–5 genuinely different approaches (default 3) against `goal` without pre-committing to a winner, or up to 16 slots for structured multi-factor experiments such as fractional factorial designs.
3. **Prepare isolated worktrees:** From the primary worktree, run `propose` passing `goal` and optional `count`, `eval_cmd`, `baseline`, and `setup_cmd`. Worktree placement is host-local and untracked: `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` default, placing slots in `.sim/worktrees/b#-#` in-repo or `<root>/sim-<project>-<hash>/b#-#` under external mounts and `<tmpdir>`. For large repos or 8–16 slot batches, prefer a disk-backed directory over RAM-backed `/tmp`. This locks the spec in `.sim/proposals.json`, creates clean linked Git worktrees, and prints the dispatch plan.
4. **Dispatch parallel workers:** Use whichever parallel worker runtime fits the session—subagents, `/swarm` workers, or DSH—and assign one slot and approach per worker with its `worktree`, `branch`, `goal`, `eval_cmd`, and optional `setup_cmd`. When dispatching `/swarm` workers, keep `workspace: "inherit"` so each worker edits its assigned `propose` worktree directly rather than creating a duplicate clone. Every worker must:
   - Edit only its assigned worktree and never modify the primary worktree or sibling slots.
   - Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.
   - Verify locally, create linear non-merge commits, and call `record` with the shared `P#` `id` or a problem-level `name` (omitting `promote`, `observed`, and `verdict`) to stage `Q#` cleanly.
   - Never edit `<skills_dir>/` directly; draft skill updates in `.sim/skill-drafts/<name>.md`. Never pass `promote: true` or `dismiss: true` on `record` or `check_tools`, and never call `select`, `archive`, `consolidate`, or `propose`.
5. **Delegate selection via `/sim-select`:** Follow `/sim-select` to spawn a fresh Selector subagent with a 1-line batch pointer; the Selector pulls `summary` and `propose` status directly and calls `select` to promote the winner or dismiss all and clean up the batch automatically. On large multi-factor batches, summarize main and interaction effects in the winner's `observed` outcome, record only standout `falsified` interactions if warranted, and let `select` dismiss the remaining cells.
