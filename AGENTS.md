<!-- SIM:START -->
## SIM Memory (managed by sim-harness — do not hand-edit)

1. Call `summary` (`sim summary`) at task start and after compaction.
2. Queue substantive tested or awaiting-feedback attempts via `queue` (`sim queue`).
3. Workers do not run `promote`, `archive`, or `consolidate`; the coordinator (or solo agent) reviews pending entries via `summary` (`include_queue: true`) and accepts or dismisses queued entries via `promote` (`sim promote`).
<!-- SIM:END -->
