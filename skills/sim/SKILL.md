---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated hypotheses/fixes plus tools/ -> SKILL.md enforcement. In any project with a .sim/ directory, run `sim summary` at the start of a task and after context compaction (the synced instruction-file block defaults to a static pull pointer for prompt-cache efficiency; optional snapshots may be capped or truncated). Use for /sim init, /sim onboard (canonicalize existing repos), /sim log (record tested hypotheses/fixes), /sim check (verify tools have SKILL.md), and before retrying an approach or building a helper script.
---

# /sim — evaluated SIM ledger & tool-skill gate

`sim-harness` keeps a per-project ledger of **evaluated** attempts (`.sim/ledger.json`) and
syncs a 100% static pull pointer by default (`push_max_chars: 0`, so ledger writes never edit
instruction files or invalidate the LLM prompt cache) — or an opt-in size-capped snapshot —
into the managed `<!-- SIM:START --> ... <!-- SIM:END -->` block of your configured instruction
files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and/or `.agents/rules/`). It is *not* a TODO list:
only log attempts that were actually tested.

## Start of every task: `sim summary`

Run `sim summary` before you start work in a project that has `.sim/` (and again after context
compaction). It prints the current, complete briefing: evaluated problems, ruled-out dead ends,
and registered tools. Under the default `push_max_chars: 0`, the synced instruction-file block
is a static pointer only (to keep the LLM input prompt cache warm); even with opt-in snapshots
(`--push-max-chars 6000`), coding-agent harnesses commonly truncate per-file instructions beyond
24 KB (24,000 bytes) or demote always-on files beyond ~20k aggregate tokens to file pointers.
Use `sim summary --focus P#` or `--tag <t>` to expand the area you are about to touch.

## Running the CLI

Use `sim <command>` if `sim` is on `PATH` (via `pnpm add -g` / `pnpm link --global`).
Otherwise run the bundled CLI directly at `node ../../dist/cli.js <command>` resolved relative to
this `SKILL.md` file (i.e. `node <plugin-root>/dist/cli.js <command>`)—no separate global CLI
install is required after `agy plugin install` or `dsh plugin add`.
Commands find the project by walking up to the nearest `.sim/config.json`; pass `-C <dir>` to
be explicit. All mutating commands acquire `.sim/.lock` automatically so parallel agents do not
clobber `next_id`, `ledger.json`, or synced instruction files.

## /sim init — tailor to this project

Ask the user these 4 brief questions (offer the defaults), then run `sim init`:

1. **Optional metadata fields** to tag problems with (e.g. `reference`, `repro`, `metric`,
   `phase`). Default: none → omit `--meta-fields`.
2. **Tools & skills convention**: tools dir (default `tools`, `''` disables), skills dir
   (default `.agents/skills`), tool gate mode `enforce` | `warn` | `off`, and whether to install
   the staged Git `pre-commit` hook (`sim install-git-hook`).
3. **Summary & auto-sync**: summary budget in chars (default `3500`), hard cap for the synced
   block (default `0` = 100% static "run `sim summary`" pointer so writes never edit instruction
   files or bust the LLM prompt cache; opt into pushed snapshots with e.g. `--push-max-chars 6000`,
   optionally paired with `--no-auto-sync` and manual `sim sync` between sessions), auto-sync on
   write (default yes; a no-op once initialized under default `push_max_chars: 0`).
4. **VCS & sync targets**: `tracked` (commit `.sim/`, default) or `local`
   (`.git/info/exclude`, never `.gitignore`); peer sync targets such as `AGENTS.md:fenced`
   (default), `CLAUDE.md:fenced`, `GEMINI.md:fenced`, or
   `.agents/rules/sim-harness.md:standalone`. Avoid duplicating the same block across multiple
   always-on files read by the same harness so you stay well within ~20k aggregate tokens.

```bash
sim init --meta-fields reference repro --tools-dir tools --skills-dir .agents/skills \
  --tool-gate-mode enforce --summary-budget-chars 3500 --push-max-chars 0 --auto-sync \
  --vcs-mode tracked --sync-target AGENTS.md:fenced
sim install-git-hook   # optional: idempotently adds staged tool-skill check to .git/hooks/pre-commit
```

Re-running `init` reconfigures (only the flags you pass change); the ledger is never
overwritten. `init`, `sync`, and writes warn on stderr when a sync target exceeds 24 KB
(24,000 bytes) or aggregate always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
`.agents/rules/*.md`) exceed ~20k tokens.

## /sim onboard — canonicalize an existing project

Use `/sim onboard` when adopting `sim-harness` in a repository that already has experiment
history, debugging notes, or helper scripts. Follow these 5 steps in order:

1. **Initialize if needed:** If `.sim/config.json` does not exist yet, run `/sim init` first.
2. **Mine existing sources (read-only first):**
   - Inspect recent/relevant git history (`git log --stat`, revert commits, PR/commit messages
     describing failed attempts or regressions).
   - Scan project notes, docs, ADRs, issue/debug logs, and existing instruction files
     (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/`) for already-tested hypotheses, dead ends,
     and fixes.
   - Inventory scripts and helper tools across `tools/`, `scripts/`, `bin/`, or scattered root
     directories, noting overlapping/duplicate scripts and missing `<skills_dir>/<name>/SKILL.md`
     files.
3. **Present a reviewable plan to the user (do NOT bulk-mutate before approval):**
   - Draft a reviewable `batch.json` containing only **evaluated** problems/attempts (never
     untested TODOs) plus distilled `ruled_out[]` rollups where multiple dead ends were tried:
     ```json
     {
       "problems": [
         {
           "name": "Concise problem title",
           "tags": ["area"],
           "meta": {},
           "ruled_out": ["Distilled dead end summary"],
           "attempts": [
             {
               "hypothesis": "...",
               "change": "...",
               "predicted": "...",
               "observed": "...",
               "verdict": "falsified",
               "reverted": true,
               "files": ["src/..."],
               "evidence": ["..."],
               "timestamp": "2026-11-28T15:10:00Z"
             }
           ]
         }
       ]
     }
     ```
   - Run `sim import batch.json --dry-run [--archive-resolved]` to verify schema validity and
     deduplication counts.
   - Show the user: (a) the proposed problems/attempts/rollups summary from `--dry-run`, and
     (b) a **duplicate-tool & consolidation report** listing surviving tools to keep in
     `tools_dir`, redundant scripts to merge/delete, and missing `SKILL.md` files to create.
4. **Import atomically after user approval:**
   ```bash
   sim import batch.json                  # add --archive-resolved to archive problems whose latest verdict is fixed
   ```
5. **Document surviving tools & enable the pre-commit gate:**
   - Consolidate any approved duplicate scripts into `tools_dir`.
   - Generate `<skills_dir>/<name>/SKILL.md` (with `name` and `description` frontmatter) for
     every surviving tool that lacks one.
   - Verify with `sim check-tools`, run `sim install-git-hook` if desired, and remove the
     temporary `batch.json` file.

## /sim log — record an evaluated attempt

Before trying something, run `sim summary` (or `sim summary --focus P#`) and `sim show P#` /
`sim find <words>` for the area you are touching. **Never repeat a `falsified` attempt
without new contradicting evidence.**

After testing, record the outcome (1–2 sentence fields; raw logs go in `--evidence` files):

```bash
sim log --name "Reflection pass output inverted and dark on case_04" \
  --hypothesis "Vulkan viewport Y-flip missing in reflection pass" \
  --change "Flipped projection Y in src/render/reflection_pass.cpp" \
  --predicted "Reflections match reference orientation" \
  --observed "Geometry inverted upside-down; darkness unchanged" \
  --verdict falsified --reverted --files src/render/reflection_pass.cpp \
  --evidence captures/p1_a1_diff.png --tags vulkan reflections \
  --meta reference=refs/case_04.png
```

- Use `--id P#` for an existing problem (aliases are followed); `--name` reuses an existing
  problem whose normalized name matches.
- Verdicts: `falsified` | `partial` | `fixed` | `regressed`. All non-archived problems rank
  equally by `--focus` → `--tag` → most recently updated (`updated_at`), displaying verdict
  counts (e.g. `2 falsified, 1 fixed`).
- `--harness` and `--model` are strictly optional audit tags (omitted from the compact briefing,
  shown in `sim show`; default from `$SIM_HARNESS` / `$SIM_MODEL`).
- Archiving: `sim archive P#` hides a problem from the default briefing; `sim unarchive P#`
  restores it. Logging against an archived problem fails with a hint unless `--reopen` is passed.
- Distill many dead ends: `sim rule-out P# "<concise dead end>"`.
- Deduplicate problems: `sim merge <src> <dst>`.
- Reading: `sim summary [--focus P#] [--tag t]`, `sim show P#`,
  `sim find <query> [--tag t] [--verdict v] [--include-archived]`.
- `sim sync` re-renders managed blocks (static no-op after `sim init` under default
  `push_max_chars: 0`; refreshes snapshots when `push_max_chars > 0`, e.g. manually between
  sessions).

## /sim check — tools must have skills

Every reusable script in `tools_dir` needs `<skills_dir>/<name>/SKILL.md` with `name`
(matching `<name>`, the file name without extension) and `description` frontmatter.

```bash
sim check-tools             # check all tools in tools_dir (refreshes snapshot if push_max_chars > 0)
sim check-tools --staged    # check only staged files under tools_dir (ignores unstaged WIP)
sim install-git-hook        # install staged tool-gate check in .git/hooks/pre-commit
```

Before writing a new helper script, check **Registered Tools** in `sim summary`; reuse or
extend an existing tool instead of rebuilding it.
