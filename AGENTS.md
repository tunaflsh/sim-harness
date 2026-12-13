<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Record problems with non-obvious root causes and recurring regressions via `record`. Skip routine fixes, features, and refactors.
3. Check existing skills and `tools/` before adding tooling; match the repo's runtime model such as in-process commands, live client APIs, helper mods, or scripts. When adding or changing tools or runtime capabilities, update their skill docs: solo agents and top-level coordinators edit `.agents/skills/<name>/SKILL.md` directly with valid `name` and `description` frontmatter; subagents, workers, and internal coordinators draft in `.sim/skill-drafts/<name>.md`.
4. Role boundaries: Subagents, workers, and internal coordinators must never edit `.agents/skills/`, pass `promote: true` or `dismiss: true` on `record` or `check_tools`, or run `archive` or `consolidate`; stage attempts via `record` without `promote` and draft skills in `.sim/skill-drafts/<name>.md`. Solo agents and top-level coordinators commit code first unless `backfill: true`, call `record` once with `promote: true`, `id: "P#"` or `name`, `what`, `observed`, and `verdict` to auto-commit `.sim/ledger.json` in tracked mode with no extra `summary` or manual ledger commit, review worker queues via `summary` with `include_queue: true`, and accept or dismiss worker skill drafts via `check_tools` with `promote: true` or `dismiss: true`.
<!-- SIM:END -->
