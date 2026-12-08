---
name: sim
description: Onboard a repository to SIM (Self-Improvement Memory) or review and consolidate its helper scripts and experiment ledger. Use when the user asks to set up, initialize, or onboard SIM in a repository.
---

# /sim

Use the SIM tools, or the `sim` CLI if MCP is unavailable.

1. **Inspect:** Scan instruction files like `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`, `.git/` hooks, `.sim/`, script directories like `tools/`, `scripts/`, and `bin/`, existing skills, git history, and project docs. If `.sim/` already exists, also call `summary`, `find` with `include_archived: true`, and `check_tools`.
2. **Confirm before writing:**
   - **Empty repo:** In 2–3 sentences, state that you will create `.sim/` with `vcs_mode: "tracked"`, add the reminder block to `AGENTS.md`, and install the staged `pre-commit` hook if `.git/` exists, then ask to proceed.
   - **Existing repo:** Present only the decisions that apply:
     - Which instruction file or files to pass in `sync_targets`
     - Whether `.sim/` should be `tracked` in Git or `local` in `.git/info/exclude`
     - Whether to point `tools_dir` at an existing script directory like `scripts`, consolidate helper scripts into `tools`, or disable the tool check with `tools_dir: ""`, plus `skills_dir` and `tool_gate_mode` if non-default
     - Whether to install the staged `pre-commit` hook, noting it safely chains with existing POSIX shell hooks and rejects non-shell hooks
     - Which already-tested experiment outcomes to backfill—focusing on reverted tries, non-obvious bug root causes, regressions, and perf or config experiments rather than routine feature commits or untested TODOs—and whether any obsolete historical problems should start archived
   - **Already onboarded:** If `.sim/` exists and the user asked for a specific change, confirm that change; otherwise present any ledger consolidations, obsolete problems to archive, config changes, or undocumented scripts to fix.
3. **Apply:**
   - Run `init` with confirmed options and `install_git_hook: true` if confirmed; re-running `init` without `force` merges passed options into `.sim/config.json` and preserves the ledger.
   - Record each confirmed past attempt chronologically with `log` using an ISO `timestamp` when known, `consolidate` any confirmed duplicate or drifted entries, and `archive` any confirmed obsolete problems.
   - Place approved scripts in `tools_dir`, write each script's full skill draft to `.sim/skill-drafts/<stem>.md` matching the exact filename stem or tool directory name with YAML `name` and `description` frontmatter, and run `promote_skills` to validate, publish to `<skills_dir>/<stem>/SKILL.md`, and remove promoted drafts.
4. **Verify:** Run `check_tools` and `summary` to confirm the ledger and tool skills are clean.
