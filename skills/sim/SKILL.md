---
name: sim
description: Self-Improvement Memory (SIM) experiment log of tested attempts and observed outcomes. In projects with .sim/, pull the briefing via sim summary at task start and after compaction. Invoke /sim to onboard a repository and consolidate tools and experiment history with the user.
---

# /sim

Use the `sim` tool. Without MCP, run `sim`, or invoke the bundled `dist/cli.js` two directories above this file via `node`.

1. **Inspect:** Scan instruction files like `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`, `.git/` hooks, `.sim/`, script directories like `tools/`, `scripts/`, and `bin/`, git history, and project docs.
2. **Confirm before writing:**
   - **Empty repo:** In 2–3 sentences, state that you will create `.sim/`, add the reminder block to `AGENTS.md`, and install the `pre-commit` hook if `.git/` exists, then ask to proceed.
   - **Existing repo:** Present only the decisions that apply: which instruction file to update, whether `.sim/` should be committed or kept local, how to consolidate duplicate or undocumented scripts, and which already-tested experiment outcomes to import—excluding untested TODOs and noting whether fixed problems should start archived. If `.sim/` already exists and the user requested a specific update, confirm that change instead.
3. **Apply:**
   - Run `init`, plus `install_git_hook` if confirmed.
   - For confirmed history imports, validate with `import` using `dry_run: true`, run `import` with `archive_resolved: true` if confirmed, and delete any temporary batch file.
   - Consolidate approved scripts into `tools_dir`, write their skill drafts to `.sim/skill-drafts/<name>.md` with `name` and `description` frontmatter, and run `check_tools` with `promote: true` to validate and publish them.
