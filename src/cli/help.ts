import { VERSION } from "../config.js";

export const MAIN_HELP = `sim — sim-harness: evaluated SIM ledger + tool-skill gate (v${VERSION})

Usage: sim [-C DIR] <command> [options]

Commands:
  init         Create or reconfigure .sim/, sync instruction files, optionally install hook
  record       Stage Q# in .sim/queue.json, promote directly (--promote), or review <Q#>
  propose      Prepare isolated linked-worktree proposal batches or inspect batch status
  select       Pick one winning Q# candidate or dismiss all and clean up the batch
  archive      Archive an obsolete problem out of default briefings (--unarchive to restore)
  consolidate  Non-destructively generalize or re-scope problems into a new entry
  summary      Print the SIM briefing of accepted problems (--include-queue for coordinator)
  find         Search accepted problems, or pass --id P#|Q# for full details
  check-tools  Validate tools_dir/skills coverage, or accept/dismiss .sim/skill-drafts/*.md
  stats        Inspect local SIM usage metrics and per-problem ledger relevance

Global options:
  -C, --cwd, --project DIR  Project root (default: nearest parent with .sim/config.json)
  --version                 Print version
  -h, --help                Show help (or \`sim <command> -h\`)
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
  --queue-rule TEXT           Custom recording policy rendered in summary; '' resets to default
  --tool-rule TEXT            Custom tooling policy rendered in summary; '' resets to default
  --install-git-hook          Idempotently insert staged pre-commit hook (chains POSIX shell hooks)
  -i, --interactive           Interactive setup prompts (requires a TTY)
  --force                     Reset config to defaults plus passed flags; keeps ledger
`,
  record: `Usage: sim record (--id P# | --name "...") --what "..." [--predicted "..."]
                  [--observed "..."] [--verdict falsified|partial|fixed|regressed]
                  [--reverted | --no-reverted] [--files ...] [--evidence ...]
                  [--commits ...]
                  [--backfill | --base-commit REV --tip-commit REV]
                  [--timestamp ISO] [--promote] [--on-pushed revert|rewrite]
       sim record (<Q#> | --id <Q#>) (--promote | --dismiss | --continue)
                  [--on-pushed revert|rewrite] [--observed "..."] [--verdict V]
                  [--problem-id P# | --name "..."] [--reverted | --no-reverted]

Hygiene: keep one specific root cause per P# and one focused attempt per call;
never dump unrelated fixes or wave/milestone changelogs into a catch-all P#,
and record failed or reverted hypotheses as separate --verdict falsified attempts.
`,
  propose: `Usage: sim propose --goal TEXT [--count N]
                   [--eval-cmd CMD] [--baseline TEXT] [--setup-cmd CMD] [--json]
       sim propose --status [--batch-id B#] [--json]
       sim propose status [--batch-id B#] [--json]
  --count N                   Worktree count (2-16, default 3)
`,
  select: `Usage: sim select [--batch-id B#] --winner <Q#> --verdict V --observed "..."
                  [--problem-id P# | --name "..."] [--falsified <Q#>:<observed>]... [--json]
       sim select [--batch-id B#] --dismiss-all
                  [--falsified <Q#>:<observed>... [--problem-id P# | --name "..."]] [--json]
`,
  archive: `Usage: sim archive (<P#> | --id <P#>) [--unarchive | --archived=false]
`,
  consolidate: `Usage: sim consolidate (<P#> [P# ...] | --sources <P#>...) --name "..."
`,
  summary: `Usage: sim summary [--extra-cwds DIR...] [--budget N] [--include-queue]
  --extra-cwds DIR...         Additional SIM workspaces to include in one briefing (prints shared rules once; budget applies per workspace)
  --include-queue             Coordinator option: include pending Q# queue entries
`,
  find: `Usage: sim find ([query...] | --query TEXT) [--verdict V]... [--include-archived] [--json]
       sim find --id <P#|Q#> [--id ...] [--json]
`,
  "check-tools": `Usage: sim check-tools [--staged] [--strict] [--json]
       sim check-tools --promote [--skill <name>] [--strict] [--json]
       sim check-tools --dismiss --skill <name> [--json]
`,
  stats: `Usage: sim stats [--days N] [--include-archived] [--json]
       sim stats --reset [--json]
  --days N                    Limit metrics to the last N days
  --include-archived          Include archived problems in per-problem relevance
  --json                      Print machine-readable JSON report
  --reset                     Clear .sim/usage.jsonl
`,
};
