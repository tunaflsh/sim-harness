<!-- SIM:START -->
## SIM Instructions

Use SIM tools, or the `sim` CLI if MCP is unavailable:
1. Call `summary` at task start and after compaction to load SIM rules, tooling conventions, and experiment memory (pass `extra_cwds` when working across multiple SIM repos).
2. Subagents, workers, and internal coordinators: never edit `.agents/skills/` directly, pass `promote: true` or `dismiss: true` on `record` or `check_tools`, or run `archive` or `consolidate`; stage attempts via `record` without `promote` and draft skills in `.sim/skill-drafts/<name>.md`.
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
