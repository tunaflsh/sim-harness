---
name: sim
description: Self-Improvement Memory (SIM) experiment log of tested attempts and observed outcomes. In projects with .sim/, pull the briefing via sim summary at task start and after compaction. Invoke /sim to onboard a repository and review tool and experiment-log consolidation with the user.
---

# /sim — Project Onboarding

Onboard a repository to SIM (the project's experiment log of tested attempts and observed outcomes, plus helper-script documentation). Use the `sim` tool (or `sim` / `node ../../dist/cli.js` when running without MCP).

## 1. Inspect (read-only)
- Check instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), `.git/` and `.git/hooks/pre-commit`, and whether `.sim/` already exists.
- On non-empty repos, review git history (`git log --stat`, reverts, regressions, multi-commit bug fixes) and project docs/notes for past experiments and their observed outcomes.
- Inventory scripts in `tools/`, `scripts/`, `bin/`, or root directories for duplicates and scripts missing `<skills_dir>/<name>/SKILL.md`.

## 2. Review consolidation with the user
Walk the user through what you found in repository terms and confirm before writing any files:
- **Empty or new repo:** In 2–3 plain sentences, state what you will set up (`.sim/`, the reminder block in `AGENTS.md`, and the staged `pre-commit` check if `.git/` exists) and ask to proceed.
- **Existing repo:** Cover only what applies to this repository:
  - Where the agent reminder block should live, whether `.sim/` should be committed with the repo or kept local, and whether to enable the script check and staged `pre-commit` hook.
  - Which duplicate helper scripts to consolidate or remove, and which scripts need a `SKILL.md`.
  - Which past experiment outcomes from git history or notes to import (only actually tested attempts, never untested TODOs), and whether already-fixed problems should start archived. If `.sim/` already exists, validate counts with `import` (`dry_run: true`) first.

If `.sim/` already exists and the user asked for a specific follow-up after `/sim`, address it or review proposed updates with the user first. Stop and wait for confirmation before changing any files.

## 3. Apply after confirmation
1. Run `init` with the confirmed setup (and `install_git_hook` if confirmed).
2. If past experiment outcomes were confirmed: validate with `import` (`dry_run: true`), then import (`archive_resolved: true` if confirmed) and remove any temporary batch file.
3. Consolidate confirmed duplicate scripts into `tools_dir`, draft or write skill docs (`name` matching the script filename without extension, plus `description` frontmatter) for each undocumented script, and run `check_tools` (with `promote: true` if promoting from `.sim/skill-drafts/`).
