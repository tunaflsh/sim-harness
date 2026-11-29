---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated hypotheses/fixes plus tools/ -> SKILL.md enforcement. In any project with a .sim/ directory, run `sim summary` at the start of a task and after context compaction (the AGENTS.md copy may be truncated or missing). Use for /sim init, /sim log (record a tested hypothesis or fix), /sim check (verify tools have SKILL.md), and before retrying an approach or building a helper script.
---

# /sim — evaluated SIM ledger & tool-skill gate

`sim-harness` keeps a per-project ledger of **evaluated** attempts (`.sim/ledger.json`) and
pushes a compact, size-capped snapshot into the managed `<!-- SIM:START --> ... <!-- SIM:END -->`
block of `AGENTS.md` (and other configured targets). It is *not* a TODO list: only log attempts
that were actually tested.

## Start of every task: `sim summary`

Run `sim summary` before you start work in a project that has `.sim/` (and again after context
compaction). It prints the current, complete briefing: evaluated problems, ruled-out dead ends,
and registered tools. Do not rely on the copy in `AGENTS.md` alone: harnesses truncate large
instruction files (Antigravity replaces `AGENTS.md` above 24 KB, or AGENTS.md + rules above ~20k
tokens, with a file pointer), and the synced copy is capped at `push_max_chars` anyway.
Use `sim summary --focus P#` or `--tag <t>` to expand the area you are about to touch.

## Running the CLI

Use `sim <command>` if `<sim-harness>/bin` is on `PATH`; otherwise run
`python3 <sim-harness>/core/sim_cli.py <command>` (default checkout:
`/home/tunaflsh/sim-harness`). Commands find the project by walking up to the nearest
`.sim/config.json`; pass `-C <project-dir>` to be explicit.

## /sim init — tailor to this project

Ask the user these 4 brief questions (offer the defaults), then run one `init` command:

1. **Optional metadata fields** to tag problems with (e.g. `reference`, `repro`, `metric`,
   `phase`). Default: none → `--meta-fields` omitted.
2. **Tools & skills convention**: tools dir (default `tools`, `''` disables), skills dir
   (default `.agents/skills`), tool gate mode `enforce` | `warn` | `off`.
3. **Summary & auto-sync**: summary budget in chars (default `3500`), hard cap for the synced
   block (default `6000`; `0` = only the "run `sim summary`" pointer, good for an `AGENTS.md`
   already near 24 KB), auto-sync on write (default yes).
4. **VCS & sync targets**: `tracked` (commit `.sim/`, default) or `local`
   (`.git/info/exclude`, never `.gitignore`); sync targets (default `AGENTS.md:fenced`;
   optionally `.agents/rules/sim-harness.md:standalone`, `CLAUDE.md:fenced`). For Antigravity,
   pick `AGENTS.md` *or* the rules file, not both: both count toward its context limit.

```bash
sim init --meta-fields reference repro --tools-dir tools --skills-dir .agents/skills \
  --tool-gate-mode enforce --summary-budget-chars 3500 --push-max-chars 6000 --auto-sync \
  --vcs-mode tracked --sync-target AGENTS.md:fenced
```

Re-running `init` reconfigures (only the flags you pass change); the ledger is never
overwritten. `init`, `sync`, and writes warn on stderr when `AGENTS.md` exceeds 24 KB or
AGENTS.md + `.agents/rules/` exceed ~20k tokens.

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
  --meta reference=refs/case_04.png --harness antigravity --model <model>
```

- Use `--id P#` for an existing problem (aliases are followed); `--name` reuses an existing
  problem whose normalized name matches.
- Verdicts: `falsified` | `partial` | `fixed` | `regressed`. `fixed` marks the problem
  `resolved`; any other verdict marks it `active`.
- Distill many dead ends: `sim rule-out P# "<concise dead end>"`.
- Housekeeping: `sim status P# active|resolved|archived`, `sim merge <dup> <keep>`.
- Reading: `sim summary [--focus P#] [--tag t]`, `sim show P#`,
  `sim find <query> [--tag t] [--verdict v] [--include-archived]`.
- `sim sync` re-renders the managed block; writes auto-sync when `auto_sync_on_write` is on.

## /sim check — tools must have skills

Every reusable script in the tools dir needs `<skills_dir>/<name>/SKILL.md` with `name`
(matching `<name>`, the file name without extension) and `description` frontmatter.

```bash
sim check-tools        # exit 1 lists undocumented/invalid tools
```

Before writing a new helper script, check **Registered Tools** in `sim summary`; reuse or
extend an existing tool instead of rebuilding it.
