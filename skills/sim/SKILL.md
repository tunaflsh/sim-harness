---
name: sim
description: Onboard a repository to SIM (Self-Improvement Memory) or review and consolidate its developer tools, helper scripts, and experiment ledger. Use when the user asks to set up, initialize, or onboard SIM in a repository.
---

# /sim

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Inspect:** Scan instruction files like `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`, `.git/` hooks, `.sim/`, tool and script directories like `tools/`, `scripts/`, and `bin/`, existing skills, git history, and project docs. If `.sim/` already exists, also call `summary` with `include_queue: true`, `find` with `include_archived: true`, and `check_tools`.
2. **Orient and discuss before writing:**
   - Start with 2–3 plain-English sentences explaining what SIM is and what belongs in it: a shared ledger of problems, what was tried, and what worked or failed so future sessions do not repeat dead ends or break past fixes, plus an optional convention for keeping reusable developer tools, helper scripts, and diagnostic subprojects documented as skills. Clarify that problems with non-obvious root causes, failed hypotheses, recurring regressions, and tuning or config experiments belong in the ledger—not routine fixes, features, refactors, or untested TODOs.
   - **Empty repo:** Recommend the default setup in plain English—creating `.sim/` tracked in Git, adding a short reminder block to `AGENTS.md`, and installing the staged `pre-commit` hook if `.git/` exists—and ask whether the user wants to adjust anything or proceed.
   - **Existing repo:** Lead with a concrete setup recommendation tailored to the repo in plain English rather than a raw config-key questionnaire, then open a focused design discussion on what applies:
     - Whether the default SIM instruction 2 fits this project, or whether a narrower domain-specific `queue_rule` is warranted, using concrete examples from git history or docs as conversation starters rather than a yes/no dump
     - Whether reusable developer tools or helper scripts make sense for this repo, and whether to point at an existing tools directory, organize CLI scripts and standalone build-managed tool subprojects into `tools/`, or disable the tool check for now. Note that `tools_dir` checks only top-level entries: files that are executable, have a shebang, or use a script extension, plus top-level directories directly containing `__main__.py`, an executable, or a standard project manifest such as `build.gradle*`, `pom.xml`, `Cargo.toml`, `go.mod`, `CMakeLists.txt`, `meson.build`, `pyproject.toml`, or `package.json`. Docs, configs, lockfiles, and plain directories like `src/` or `tests/` are ignored automatically, and `tools_ignore` globs exclude any non-tool subproject exceptions.
     - Any repo-specific tradeoffs that matter here, such as which instruction file to update, committing `.sim/` vs keeping it local in `.git/info/exclude`, or installing the staged `pre-commit` hook which safely chains with existing POSIX shell hooks and rejects non-shell hooks
   - **Already onboarded:** If the user asked for a specific change, confirm that change; otherwise review any pending `Q#` queue items, skill drafts, ledger consolidations, obsolete problems to archive, config tweaks, or undocumented tools.
3. **Apply:**
   - Run `init` with confirmed options, passing a custom `queue_rule` only when the repo needs a narrower or domain-specific rule than the default, and `install_git_hook: true` if approved. `init` merges options into `.sim/config.json` and preserves the ledger.
   - Record confirmed historical problem entries chronologically via `queue` with `backfill: true`, `commits` set to the relevant Git commit SHA(s), and an ISO `timestamp` when known, then accept them via `promote`. Future sessions can jump straight to `git show <sha>` from inline commit SHAs in `summary` or inspect enriched commit metadata and changed files via `find`. Review existing pending `Q#` items via `promote`, `consolidate` confirmed duplicate or drifted entries, and `archive` confirmed obsolete problems.
   - Place approved scripts and standalone tool subprojects in `tools_dir`, write each tool's full skill draft to `.sim/skill-drafts/<stem>.md` matching the exact filename stem or tool directory name with YAML `name` and `description` frontmatter, and run `promote` with `skills: true` to validate, publish to `<skills_dir>/<stem>/SKILL.md`, and remove promoted drafts.
4. **Verify:** Run `check_tools` and `summary` with `include_queue: true` to confirm the ledger, pending queue, and tool skills are clean.
