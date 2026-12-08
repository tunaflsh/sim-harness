<!-- SIM:START -->
## SIM Memory (managed by sim-harness — do not hand-edit)

1. Call `summary` (`sim summary`) at task start and after compaction.
2. Workers queue substantive tested or awaiting-feedback attempts via `queue` (`sim queue`) and do not run `log`, `promote`, `archive`, or `consolidate`.
3. The coordinator (or solo agent) reviews and accepts or dismisses queued entries via `promote` (`sim promote`), logs directly verified attempts via `log` (`sim log`), and uses `queue` when awaiting delayed feedback.
<!-- SIM:END -->
