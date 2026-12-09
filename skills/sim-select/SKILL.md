---
name: sim-select
description: Spawn a fresh read-only Selector subagent that pulls locked batch criteria and queued SIM candidates directly via propose select without conversation history or prompt round trips, then land the winner via promote and clean up. Use when evaluating a completed proposal batch.
---

# /sim-select

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Check readiness:** Run `propose` with `action: "status"` to confirm the batch has queued candidates and resolve any dirty, unqueued, or merge-commit slots before selecting.
2. **Spawn a fresh read-only Selector with a 1-line pointer:** Do not call `propose` with `action: "select"` in the coordinator or copy-paste criteria, diffs, conversation history, or Proposer rationales into the handoff. Invoke the bundled `sim-selector` subagent if available, or launch a fresh read-only subagent, with only:
   `Evaluate proposal batch <B#> in <cwd>: call summary and propose with action "select" for <B#>, inspect candidates read-only, and return a ranked verdict with winning Q#, verdict, self-contained observed text free of Q# IDs, and non-winner dispositions.`
3. **Land the verdict and clean up:** Back in the top-level coordinator:
   - Run `promote` on the winning `Q#` using the Selector's `verdict` and self-contained `observed` summary.
   - Discard each non-winner via `promote` with `dismiss: true`, or record instructive failures via `promote` with `verdict: "falsified"` and a self-contained `observed` note.
   - Run `propose` with `action: "cleanup"` to remove any crashed-worker orphans and close finished batches.
