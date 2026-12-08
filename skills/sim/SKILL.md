---
name: sim
description: Onboard a repository to SIM (Self-Improvement Memory) or review and consolidate its helper scripts and experiment ledger. Use when the user asks to set up, initialize, or onboard SIM in a repository.
---

# /sim

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Inspect:** Scan instruction files like `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`, `.git/` hooks, `.sim/`, script directories like `tools/`, `scripts/`, and `bin/`, git history, and project docs.
2. **Confirm before writing:**
   - **Empty repo:** In 2–3 sentences, state that you will create `.sim/`, add the reminder block to `AGENTS.md`, and install the `pre-commit` hook if `.git/` exists, then ask to proceed.
   - **Existing repo:** Present only the decisions that apply: which instruction file to update, whether `.sim/` should be committed or kept local, how to consolidate duplicate or undocumented scripts, and which already-tested experiment outcomes to record—excluding untested TODOs and noting whether obsolete historical problems should start archived. If `.sim/` already exists and the user requested a specific update, confirm that change instead.
3. **Apply:**
   - Run `init`, passing `install_git_hook: true` if confirmed.
   - Record each confirmed past attempt with `log` using its historical `timestamp` when known, and `archive` obsolete historical problems if confirmed.
   - Consolidate approved scripts into `tools_dir`, write their skill drafts to `.sim/skill-drafts/<name>.md` with `name` and `description` frontmatter, and run `promote_skills` to validate and publish them.
