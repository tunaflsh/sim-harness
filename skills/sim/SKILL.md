---
name: sim
description: Self-Improvement Memory (SIM) experiment log of tested attempts and observed outcomes. In projects with .sim/, pull the briefing via sim summary at task start and after compaction. Invoke /sim to onboard a repository and consolidate tools and experiment history with the user.
---

# /sim

Use the `sim` tool (or `sim` / `node ../../dist/cli.js` without MCP).

1. **Inspect (read-only):** Check instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), `.git/` + `pre-commit` hook, existing `.sim/`, scripts (`tools/`, `scripts/`, `bin/` — duplicates and missing `SKILL.md`), and git history/docs for already-tested experiment outcomes (never untested TODOs).
2. **Confirm with the user before writing:**
   - **Empty repo:** State the default setup (`.sim/`, `AGENTS.md` pointer, and `pre-commit` hook if `.git/` exists) in 2–3 sentences and ask to proceed.
   - **Existing repo:** Cover only what applies (instruction file & Git tracking, duplicate/undocumented scripts, and candidate past attempts to import, noting whether fixed items should start archived). If `.sim/` already exists and the user gave a follow-up request, address or confirm those updates instead.
3. **Apply:**
   - Run `init` (and `install_git_hook` if confirmed).
   - If importing past attempts, validate with `import` (`dry_run: true`), run `import` (`archive_resolved: true` if confirmed), and remove any temp batch file.
   - Consolidate scripts into `tools_dir`, draft or write `<name>` skill docs (`name` + `description` frontmatter), and run `check_tools` (`promote: true` to finalize drafts from `.sim/skill-drafts/`).
