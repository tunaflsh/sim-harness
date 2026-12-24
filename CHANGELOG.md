# Changelog

All notable changes to `sim-harness` are documented here. Entries follow [Semantic Versioning](https://semver.org/) and are injected automatically when a repository's `.sim/config.json` `harness_version` diverges from the installed `sim-harness` version.

## [3.3.0] - 2026-12-24

### Added
- **Optional `problem_id` and `name` overrides on `select`:** `select` (MCP, DSH `sim_select`, and CLI `--problem-id` / `--name`) now accepts an optional `problem_id` to attach the entire batch to an existing `P#` or an optional `name` to give the shared `P#` a clean problem-level title instead of inheriting an approach-specific worker title.

### Fixed
- **Automatic single-`P#` grouping across `sim-propose` batches in `select`:** `select` now automatically attaches the winning candidate and every recorded `falsified` runner-up to one shared `P#`—even when parallel workers queued with distinct approach-specific `name` strings—and unifies multiple `falsified` candidates under `dismiss_all: true` onto one shared `P#` (rejecting ambiguous multi-`P#` conflicts upfront until `problem_id` or `name` is specified). Deduplicated `select` `problem_ids` in `.sim/usage.jsonl` telemetry and exposed `promoted_problem_id` under `dismiss_all` + `falsified` JSON output.

## [3.2.0] - 2026-12-24

### Added
- **Multi-workspace `summary` (`extra_cwds` / `--extra-cwds`):** `summary` now accepts optional `extra_cwds` on MCP/DSH and `--extra-cwds DIR...` (`--extra-cwd` alias) on CLI to combine multiple SIM workspaces into one briefing, printing shared rules once followed by a labeled `## Workspace:` section with each repo's own policies, problem list/index, and per-repo usage telemetry.

### Changed
- **Minimal cache-stable `AGENTS.md` pointer & single-source-of-truth rules in `summary`:** Folded per-repo `queue_rule` (`Recording policy`), `tool_rule` (`Tooling policy`), and solo/coordinator recording mechanics into `summary` and trimmed the synced `<!-- SIM:START -->` block in `AGENTS.md` down to a minimal 2-line stub (~70% smaller: `summary` pull + worker safety boundary). Reconfiguring `queue_rule`, `tool_rule`, or `tools_dir` via `init` now updates `.sim/config.json` without rewriting `AGENTS.md` or invalidating LLM prompt caches. Run `init` (`sim init`) on existing repos to adopt the slimmer `AGENTS.md` block.

## [3.1.0] - 2026-12-24

### Added
- **Multi-factor `/sim-propose` capacity (`MAX_PROPOSE_COUNT = 16`):** Raised the `propose` slot cap from 5 to 16 (keeping default 3 and recommending 2–5 for general design comparisons) to support structured multi-variable experiments such as 8-, 12-, and 16-run fractional factorial designs.

### Changed
- **Symptom-driven `/sim-propose` discovery and `/swarm` routing:** Rewrote `skills/sim-propose/SKILL.md` to trigger proactively on competing algorithms, heuristics, architectures, fixes, or coupled variables against a reproducible benchmark or verification baseline rather than only Mock E2E bugfixes. Clarified worker-runtime agnosticism (subagents, `/swarm` workers with `workspace: "inherit"`, or DSH), added the `/swarm` vs. `/sim-propose` routing contrast to `skills/sim-propose/SKILL.md` and `rules/subagents.md`, and extended `rules/subagents.md` to cover `/swarm` sessions without adding bloat to `AGENTS.md`.

## [3.0.0] - 2026-12-23

### Breaking Changes & Migration
- **Removed `tags` across MCP, DSH, CLI, ledger, queue, and usage analytics:** Removed the `tags` argument and `--tag` / `--tags` CLI flags from `summary`, `find`, `record`, and `consolidate`, and removed tag rendering from problem header brackets. Production telemetry across 787 live calls showed `0%` tag filtering while tags bloated summary indexes. Existing `.sim/ledger.json` and `.sim/queue.json` files with legacy `tags` fields load cleanly without error and drop `tags` automatically on the next save.
- **Migration steps for existing `2.x` repositories:**
  1. Run `init` (`sim init`) in the primary worktree to update `.sim/config.json` to `harness_version: "3.0.0"` and refresh the `<!-- SIM:START -->` pointer block in synced instruction files.
  2. Remove any `--tag` / `--tags` flags or `tags` arguments from repo-local skills, scripts, custom `queue_rule` text, or subagent prompts.
  3. Inspect large catch-all `P#` problems in `.sim/ledger.json` and archive obsolete wave umbrellas or split future fixes into one specific root cause per `P#`.
  4. Update any separately installed global `sim` CLI (`pnpm add -g`) so pre-commit hooks match `3.0.0`.

### Added
- **Full 1:1 MCP ↔ CLI parity:** Every MCP tool name and parameter is now accepted verbatim on the `sim` CLI, including `--cwd` as a global alias for `-C` / `--project`, `sim check_tools` as an alias for `sim check-tools`, automatic `--snake_case` to `--kebab-case` normalization, `--flag=true|false` boolean values, `sim find --query` and `--verdicts`, `sim archive --id` and `--archived=false`, `sim consolidate --sources`, and `sim init --sync-targets`.
- **Anti-mega-problem wave-dumping guardrails (`P17`):** Tightened `DEFAULT_QUEUE_RULE`, `SUMMARY_RULES`, MCP/DSH `record` schemas, and CLI help to keep one specific root cause per `P#`, forbid wave/milestone catch-all changelogs and cross-problem bundling, and record failed or reverted hypotheses as separate `falsified` attempts. Added shared non-blocking soft hygiene warnings across stage and promote for high-attempt `P#` targets (`>= 8` attempts), wave/milestone prefixes, and buried falsified tries inside `fixed` or `partial` attempts—improving 3-scenario live `agy` + `dsh` E2E pass rate from `7/12` (`0/4` on Scenario B) to `12/12` with zero false-positive blocking.

## [2.0.1] - 2026-12-15

### Fixed
- **Plugin `bin/sim` on `$PATH`:** Shipped an executable `bin/sim` CLI shim at the plugin root (included in `package.json` `"files"`) so plugin hosts that expose `<plugin_dir>/bin` on `$PATH`—including Antigravity chats, subagents, and `/swarm` workers without MCP access—can run `sim` directly without a manual `~/.local/bin/sim` wrapper or global npm/pnpm install.

## [2.0.0] - 2026-12-13

### Breaking Changes & Migration
- **Unified `queue` and `promote` into `record`:** Removed `queue` and `promote` across MCP, DSH (`sim_queue` / `sim_promote`), and CLI (`sim queue` / `sim promote`). Calling `record` without `promote` safely stages `Q#` for subagents and workers; solo agents and top-level coordinators pass `promote: true` for 1-step recording with automatic `.sim/ledger.json` commit, or review queued `Q#` entries with `promote: true`, `dismiss: true`, or `continue: true`.
- **Decoupled skill drafts into `check_tools`:** Moved skill-draft acceptance and dismissal to `check_tools` (`promote: true` / `dismiss: true`; CLI `sim check-tools --promote` / `--dismiss --skill <name>`). Solo agents and top-level coordinators now edit `<skills_dir>/<name>/SKILL.md` directly; subagents and workers draft in `.sim/skill-drafts/<name>.md`.
- **Replaced `propose` `base_dir` with untracked `sim.proposeDir`:** Removed `base_dir` / `--base-dir` from `propose` and removed any `.sim/local.json` or `propose_dir` config keys. Worktree placement now resolves from `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` default.
- **Strict version gate (`config.version: 2`, `harness_version`):** `.sim/config.json` now tracks full `major.minor.patch` `harness_version`. All SIM tools and CLI commands other than `init` fail fast with release notes whenever the installed version diverges from the repo.
- **Migration steps for existing `1.0.0` repositories:**
  1. Run `init` (`sim init`) in the primary worktree to update `.sim/config.json`, refresh the `<!-- SIM:START -->` block in synced instruction files, and update `.git/info/exclude`.
  2. Review any custom `queue_rule` or `tool_rule` in `.sim/config.json`, plus any repo-local docs, rules, skills, subagent prompts, or scripts that still reference `queue`, `promote`, `base_dir`, or unconditional solo skill drafting.
  3. Run `check_tools` (`sim check-tools`) and resolve any newly discovered `tools/` manifest subprojects (add a hub skill or `tools_ignore` entry) or invalid standalone `<skills_dir>/*/SKILL.md` frontmatter.
  4. For large-build repos that previously passed `base_dir` to `propose`, set `git config sim.proposeDir .sim/worktrees` or `SIM_PROPOSE_DIR`, and delete any obsolete `.sim/local.json`.
  5. If an oversized instruction file (`> 24 KB`) still has its existing `<!-- SIM:START -->` block near the bottom, move the block to the top so harnesses do not drop it on truncation.
  6. Update any separately installed global `sim` CLI (`pnpm add -g`) so pre-commit hooks match the plugin version.

### Added
- **Commit traceability (`commits[]`):** Non-reverted promotes automatically capture landed commit SHAs, `summary` renders inline `[@sha]` references, and `find` enriches ID lookups with live Git commit metadata and changed files.
- **Local usage telemetry (`sim stats`):** Appends lightweight tool telemetry to `.sim/usage.jsonl` with size-capped rotation and CLI analytics (compatible with legacy `queue`/`promote` entries).
- **Broader tooling & standalone skill validation:** `check_tools` discovers standalone manifest subprojects in `tools/` (`build.gradle*`, `pom.xml`, `Cargo.toml`, `go.mod`, `CMakeLists.txt`, `meson.build`, `pyproject.toml`, `package.json`), validates all standalone `<skills_dir>/*/SKILL.md` frontmatter in full and `--staged` modes, and supports optional `tool_rule` in `.sim/config.json`.
- **Excluded `.sim/skill-drafts/` & worktree carry-over:** Excludes `.sim/skill-drafts/` via `.git/info/exclude` so worker drafts never dirty Git or leak into `git add -A`, and automatically copies `.sim/skill-drafts/*.md` from winning linked worktrees into primary on `select` / land before worktree removal.
- **Mock E2E benchmark harness:** Added `tools/e2e-run.mjs` with isolated `agy`/`dsh` staging and exact token/USD cost tracking.

### Changed
- **Top-of-file SIM block insertion:** `applyFenced` now prepends new `<!-- SIM:START -->` blocks at the top of instruction files (immediately after leading YAML frontmatter when present) so oversized `AGENTS.md` files do not lose SIM instructions to 24 KB truncation.
- **Leaner MCP schemas:** Trimmed descriptions on unchanged tools (`-17.3%` always-on surface chars vs. `1.0.0`) while keeping explicit action-matrix guidance on `record` and `check_tools`.

### Fixed
- Hardened `.sim/.lock` stale-lock recovery and symlink safety, `select` `reverted` polarity guards, `git config --includes` resolution, and staged `check-tools` ready-draft hints.

## [1.0.0] - 2026-12-10

### Added
- Initial release of `sim-harness` with `.sim/ledger.json` experiment memory, `.sim/queue.json` pending queue, staged Git `pre-commit` tool-to-skill gate, `/sim` onboarding, `/sim-propose` parallel linked-worktree batches, and `/sim-select` pull-by-Selector evaluation across Antigravity MCP, DSH/Cordis, and CLI.
