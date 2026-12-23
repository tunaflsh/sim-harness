<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction.
2. Record problems with non-obvious root causes and recurring regressions via `record`: keep one specific root cause per `P#`, never dump unrelated fixes or wave/milestone changelogs into a catch-all `P#` or bundle them in one call, and log failed or reverted hypotheses as separate `verdict: "falsified"` attempts. Skip routine fixes, features, and refactors.
3. Check existing skills and `tools/` before adding tooling; match the repo's runtime model such as in-process commands, live client APIs, helper mods, or scripts. When adding or changing tools or runtime capabilities, update their skill docs: solo agents and top-level coordinators edit `.agents/skills/<name>/SKILL.md` directly with valid `name` and `description` frontmatter; subagents, workers, and internal coordinators draft in `.sim/skill-drafts/<name>.md`.
4. Role boundaries: Subagents, workers, and internal coordinators must never edit `.agents/skills/`, pass `promote: true` or `dismiss: true` on `record` or `check_tools`, or run `archive` or `consolidate`; stage attempts via `record` without `promote` and draft skills in `.sim/skill-drafts/<name>.md`. Solo agents and top-level coordinators commit code first unless `backfill: true`, call `record` once with `promote: true`, `id: "P#"` or `name`, `what`, `observed`, and `verdict` to auto-commit `.sim/ledger.json` in tracked mode with no extra `summary` or manual ledger commit, review worker queues via `summary` with `include_queue: true`, and accept or dismiss worker skill drafts via `check_tools` with `promote: true` or `dismiss: true`.
<!-- SIM:END -->

## Repository Conventions

### Release & SemVer Push Policy
Every push to `origin/main` requires a SemVer version bump matching the change scope:
- **Patch (`X.Y.Z+1`):** Bug fixes, internal refactors, and schema or wording cleanups with no new capabilities or breaking changes.
- **Minor (`X.Y+1.0`):** Backward-compatible new features, optional config fields, or new capabilities.
- **Major (`X+1.0.0`):** Breaking changes to MCP/DSH tools, CLI commands, config semantics, or agent workflow contracts.

When bumping a version:
1. Update `version` in `package.json`, `plugin.json`, `src/config.ts` (`VERSION`), and `DESIGN.md`.
2. Add a dated `## [X.Y.Z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`—the version-mismatch gate injects these entries directly into agent contexts on upgrade.
3. Rebuild `dist/` (`pnpm run build`), run `node dist/cli.js init` on this repo so `.sim/config.json` records the new `harness_version`, and verify `pnpm run typecheck && pnpm test && agy plugin validate --json .` passes with zero errors.
4. Create a signed annotated tag (`git tag -s vX.Y.Z -m "sim-harness X.Y.Z\n..."`) on the version-bump commit.

### Engineering & Verification Habits
- **Zero runtime dependencies:** Keep `package.json` `"dependencies"` empty; built `dist/*.js` files may import only `node:*` built-ins and relative local modules.
- **Committed `dist/`:** Always rebuild and commit `dist/` alongside `src/` edits, and verify typecheck, tests, and `agy plugin validate --json .` before finishing.
- **Agent-facing text changes:** Keep always-on schemas and `AGENTS.md` lean; benchmark non-trivial guidance or tool-surface changes with `tools/e2e-run.mjs` across both `agy` and `dsh` before landing.
