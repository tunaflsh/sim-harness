---
name: sim
description: Self-Improvement Memory (SIM) ledger and tool-skill gate. In any project with a .sim/ directory, pull the SIM briefing (`sim` tool `action: "summary"` with workspace `cwd`, or `sim summary`) at task start and after compaction, check prior attempts before retrying, log evaluated outcomes, and keep helper scripts documented. Use `/sim` to inspect a repository and propose a setup plan for user approval before making changes.
---

# /sim

Use the `sim` tool (always pass workspace `cwd`). If the tool is unavailable, run `sim <command>` or `node ../../dist/cli.js <command>` relative to this file.

## Onboarding (`/sim`)

When the user invokes `/sim`, follow these three steps in order. Talk to the user in plain language—do not expose internal config field names or ask the user to run subcommands. Write nothing until the user approves.

### 1. Inspect (read-only)
- Check instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), `.git/` and `.git/hooks/pre-commit`, and whether `.sim/` already exists.
- On non-empty repos, review git history (`git log --stat`, reverts, regressions, bug-fix chains) and project notes/docs for already-tested dead ends and fixes.
- Inventory scripts in `tools/`, `scripts/`, `bin/`, or root directories for duplicates and missing `<skills_dir>/<name>/SKILL.md` docs.

### 2. Propose a plan and wait for approval
Be direct—recommend the best fit for the repo and omit sections that do not apply:
- **Empty or new repo:** In 2–3 plain sentences, state what you will set up (`.sim/`, reminder block in `AGENTS.md`, and staged `pre-commit` check if `.git/` exists) and ask to proceed.
- **Existing repo:** Summarize only what applies:
  - Setup choices (instruction file, track `.sim/` in Git vs. keep local, script directory and `pre-commit` check).
  - Duplicate scripts to consolidate/remove and missing `SKILL.md` files to create.
  - Tested dead ends and fixes from git history or notes to import (never untested TODOs), and whether already-fixed items should start archived. When `.sim/` exists, validate counts with `import` (`dry_run: true`) first.

If `.sim/` already exists and the user added a specific request after `/sim`, handle it or propose a refresh plan for approval. Stop and wait for approval before changing any files.

### 3. Execute after approval
1. Run `init` with the approved settings (and `install_git_hook` if approved).
2. If past attempts were approved: validate with `import` (`dry_run: true`), then import (`archive_resolved: true` if approved) and delete any temporary batch file.
3. Consolidate approved duplicate scripts into `tools_dir`, write `<skills_dir>/<name>/SKILL.md` (`name` matching the script filename without extension, plus `description` frontmatter) for each undocumented script, and verify with `check_tools`.

## Day-to-Day Workflow (Automatic When `.sim/` Exists)

### Pull the briefing first
- At the start of every task and after context compaction, run `summary` (optionally filtered by `tags`).
- If `summary` returns a 1-line index, inspect relevant problems with `show` (accepts multiple IDs, e.g. `"P1,P3"`) or narrow with `tags` / `find`.
- Never repeat a `falsified` attempt without new contradicting evidence.

### Log evaluated attempts
- Only log attempts you actually tested.
- After testing a hypothesis or fix, call `log` with `what`, `observed`, and `verdict` (`falsified` | `partial` | `fixed` | `regressed`), plus optional `predicted`, `files`, `evidence`, and `tags`.
- Keep text fields to 1–2 sentences; store raw logs or diffs as file paths in `evidence`.
- Pass `reverted: false` (`--no-reverted`) when a falsified diagnostic change was intentionally kept; pass `reopen: true` (`--reopen`) when logging against an archived problem.
- Use `archive` / `unarchive` for settled problems and `merge` to deduplicate problems.

### Keep helper scripts documented
- Before writing a new helper script, check your available skills and `tools_dir` first; reuse or extend an existing script instead of rebuilding it.
- Every reusable script in `tools_dir` must have `<skills_dir>/<name>/SKILL.md` with valid `name` and `description` frontmatter (`check_tools` verifies this; use `staged: true` to check only staged files).
- **When to write `SKILL.md`:**
  - Single agent or isolated worktree: finish iterating on the script first, then write or update `SKILL.md` once right before committing.
  - Shared-workspace multi-agent run: workers leave `SKILL.md` untouched during active waves; the orchestrator runs `check_tools` and updates `SKILL.md` at the wave boundary before spawning the next wave.
