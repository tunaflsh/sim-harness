import { VERSION } from "../config.js";

export const MAIN_HELP = `sim — sim-harness: evaluated SIM ledger + tool-skill gate (v${VERSION})

Usage: sim [-C DIR] <command> [options]

Commands:
  init         Create or reconfigure .sim/, sync instruction files, optionally install hook
  queue        Queue a candidate Q# problem entry for coordinator review or delayed feedback
  promote      Accept or dismiss queued Q# entries and finalized .sim/skill-drafts/*.md
  propose      Prepare isolated linked-worktree proposal batches or inspect batch status
  select       Pick one winning Q# candidate or dismiss all and clean up the batch
  archive      Archive an obsolete problem out of default briefings (--unarchive to restore)
  consolidate  Non-destructively generalize or re-scope problems into a new entry
  summary      Print the SIM briefing of accepted problems (--include-queue for coordinator)
  find         Search accepted problems, or pass --id P#|Q# for full details
  check-tools  Read-only check for tools_dir coverage and pending .sim/skill-drafts/*.md
  stats        Inspect local SIM usage metrics and per-problem ledger relevance

Global options:
  -C, --project DIR  Project root (default: nearest parent with .sim/config.json)
  --version          Print version
  -h, --help         Show help (or \`sim <command> -h\`)
`;

export const SUB_HELP: Record<string, string> = {
  init: `Usage: sim init [options]
  --tools-dir DIR             Tools directory ('' disables the tool gate)
  --skills-dir DIR            Skills directory (default: .agents/skills)
  --tool-gate-mode MODE       enforce | warn | off
  --tools-ignore GLOB         Repeatable; entry glob in tools_dir to ignore
  --summary-budget-chars N    Char budget before switching to 1-line index (default: 16000)
  --vcs-mode MODE             tracked (default) | local (.git/info/exclude)
  --sync-target PATH          Repeatable; relative instruction file path (default: AGENTS.md)
  --queue-rule TEXT           Replace SIM instruction 2; pass '' to reset to default
  --tool-rule TEXT            Replace SIM instruction 3; pass '' to reset to default
  --install-git-hook          Idempotently insert staged pre-commit hook (chains POSIX shell hooks)
  -i, --interactive           Interactive setup prompts (requires a TTY)
  --force                     Reset config to defaults plus passed flags; keeps ledger
`,
  queue: `Usage: sim queue (--id P# | --name "...") --what "..." [--predicted "..."]
                 [--observed "..."] [--verdict falsified|partial|fixed|regressed]
                 [--reverted | --no-reverted] [--files ...] [--evidence ...]
                 [--commits ...] [--tags ...]
                 [--backfill | --base-commit REV --tip-commit REV]
                 [--timestamp ISO]
`,
  promote: `Usage: sim promote <Q#> [--dismiss] [--continue] [--on-pushed revert|rewrite]
                   [--observed "..."] [--verdict V] [--problem-id P# | --name "..."]
                   [--reverted | --no-reverted] [--tags ...]
       sim promote --skills [--strict] [--json]
       sim promote --skill <name> [--dismiss] [--strict] [--json]
`,
  propose: `Usage: sim propose --goal TEXT [--count N] [--base-dir DIR]
                   [--eval-cmd CMD] [--baseline TEXT] [--setup-cmd CMD] [--json]
       sim propose --status [--batch B#] [--json]
       sim propose status [--batch B#] [--json]
  --base-dir DIR              Parent dir outside repo (default: <tmpdir>/sim-propose-<project>; use disk-backed dir for large builds)
`,
  select: `Usage: sim select [--batch B#] --winner <Q#> --verdict V --observed "..."
                  [--falsified <Q#>:<observed>]... [--json]
       sim select [--batch B#] --dismiss-all [--falsified <Q#>:<observed>]... [--json]
`,
  archive: `Usage: sim archive <P#> [--unarchive]
`,
  consolidate: `Usage: sim consolidate <P#> [P# ...] --name "..." [--tags ...]
`,
  summary: `Usage: sim summary [--tag TAG]... [--budget N] [--include-queue]
  --tag TAG                   Repeatable; require all specified tags (case-insensitive)
  --include-queue             Coordinator option: include pending Q# queue entries
`,
  find: `Usage: sim find [query...] [--tag TAG]... [--verdict V]... [--include-archived] [--json]
       sim find --id <P#|Q#> [--id ...] [--json]
`,
  "check-tools": `Usage: sim check-tools [--staged] [--strict] [--json]
`,
  stats: `Usage: sim stats [--days N] [--include-archived] [--json]
       sim stats --reset [--json]
  --days N                    Limit metrics to the last N days
  --include-archived          Include archived problems in per-problem relevance
  --json                      Print machine-readable JSON report
  --reset                     Clear .sim/usage.jsonl
`,
};
