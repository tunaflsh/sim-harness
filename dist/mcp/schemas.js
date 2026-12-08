import { TOOL_GATE_MODES, VCS_MODES } from "../config/constants.js";
import { VERDICTS } from "../ledger/types.js";
export const SIM_TOOL_NAMES = [
    "summary",
    "find",
    "check_tools",
    "queue",
    "promote",
    "archive",
    "consolidate",
    "init",
];
export const READ_ONLY_SIM_TOOLS = new Set([
    "summary",
    "find",
    "check_tools",
]);
const CWD_PROP = {
    type: "string",
    description: "Workspace/project directory.",
};
export const SIM_TOOL_DEFINITIONS = [
    {
        name: "summary",
        description: "Pull the SIM experiment briefing of accepted entries (full within budget, or a 1-line index when over budget). " +
            "Call at task start and after compaction. Pending Q# queue items are hidden by default; coordinators pass include_queue=true to review them.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter briefing to problems carrying all specified tags (case-insensitive).",
                },
                budget: { type: "integer", description: "Char budget override before switching to a 1-line index." },
                include_queue: {
                    type: "boolean",
                    description: "Coordinator option: include pending Q# queue entries awaiting review or feedback (default false).",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: 'Search accepted SIM problems and attempts, OR pass id (P# or Q#, or comma-separated e.g. "P1,P3") ' +
            "for exact full details (attempt history, files, evidence paths, provenance, and lineage).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact problem or queue ID (P# or Q#), or comma-separated IDs (e.g. "P1,P3") returning full details. Cannot be combined with query/tags/verdicts.',
                },
                query: { type: "string", description: "Space-separated search terms (all terms must match)." },
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags (case-insensitive).",
                },
                verdicts: {
                    type: "array",
                    items: { type: "string", enum: [...VERDICTS] },
                    description: "Filter to attempts matching any of these verdicts.",
                },
                include_archived: { type: "boolean", description: "Include archived problems in search results." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "check_tools",
        description: "Read-only check verifying executable/script tools and tool subdirectories in tools_dir (excluding docs, data, and hidden files) " +
            "each have a matching <skills_dir>/<stem>/SKILL.md with valid YAML frontmatter (name matching <stem> and non-empty description), " +
            "and reporting pending, invalid, or orphan drafts in .sim/skill-drafts/<stem>.md.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                staged: { type: "boolean", description: "Inspect only staged files under tools_dir." },
                strict: { type: "boolean", description: "Fail on undocumented tools even in warn/off mode." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "queue",
        description: "Queue a candidate SIM attempt (Q#) for coordinator review or delayed feedback. All new attempts enter via queue " +
            "(omit observed/verdict if awaiting delayed feedback) and are later accepted into .sim/ledger.json or dismissed via promote. " +
            "Pass either id (existing P#) or name (not both).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Existing problem ID (P#). Pass either id or name (not both)." },
                name: { type: "string", description: "Problem title for a new or normalized-match problem. Pass either id or name (not both)." },
                what: { type: "string", description: "What was tried and why (1-2 sentences)." },
                predicted: { type: "string", description: "Predicted outcome (recommended when awaiting delayed feedback)." },
                observed: { type: "string", description: "Optional observed outcome if already tested locally." },
                verdict: { type: "string", enum: [...VERDICTS], description: "Optional suggested verdict if already tested locally." },
                reverted: { type: "boolean", description: "Whether changes were reverted." },
                reopen: { type: "boolean", description: "Request reopening an archived problem on promotion." },
                files: { type: "array", items: { type: "string" }, description: "Repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Repo-relative paths to logs, diffs, or captures.",
                },
                tags: { type: "array", items: { type: "string" }, description: "Tags to attach on promotion." },
                harness: { type: "string", description: "Optional harness audit tag (falls back to SIM_HARNESS env var)." },
                model: { type: "string", description: "Optional model audit tag (falls back to SIM_MODEL env var)." },
                timestamp: { type: "string", description: "Optional ISO-8601 timestamp." },
                base_commit: {
                    type: "string",
                    description: "Optional base commit hash or ref for the change range (auto-chained from the latest pending Q# in the same worktree or worktree fork point, verified as an ancestor of tip_commit with linear non-merge history).",
                },
                tip_commit: {
                    type: "string",
                    description: "Optional tip commit hash or ref for the change range (defaults to current HEAD in Git repos and verified as a valid commit).",
                },
            },
            required: ["cwd", "what"],
        },
    },
    {
        name: "promote",
        description: "Coordinator (or solo agent) selector tool: accept or dismiss queued SIM attempts (Q#) and finalized tool skill drafts in .sim/skill-drafts/<stem>.md. " +
            "Pass id (Q#) to promote a queued attempt into .sim/ledger.json (supplying or overriding observed/verdict as needed) or dismiss it with dismiss=true; " +
            "by default (git=true), promotes cherry-pick unlanded base_commit..tip_commit commits onto primary and clean up unshared linked worktrees/branches, while dismiss or reverted=true drops unshared linked worktrees/branches or excises unpushed commits via git reset --hard / git rebase --onto (remapping later pending Q# commits). " +
            "On cherry-pick or rebase conflict, Q# stays queued with conflict state; resolve conflicts, stage with git add, and call promote with continue=true to finish Git continuation, worktree cleanup, stacked Q# SHA remapping, and ledger update (pass git=false for ledger-only ops). " +
            "Pass skills=true or skill=<stem> to validate and atomically publish drafts to <skills_dir>/<stem>/SKILL.md (or skill=<stem> with dismiss=true to delete a draft).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Queued entry ID (Q#) to promote into .sim/ledger.json or dismiss." },
                skills: { type: "boolean", description: "Promote all valid finalized drafts in .sim/skill-drafts/<stem>.md." },
                skill: { type: "string", description: "Single skill draft stem to promote (or delete when dismiss=true)." },
                dismiss: { type: "boolean", description: "Dismiss the specified Q# entry or skill draft instead of promoting." },
                continue: {
                    type: "boolean",
                    description: "For Q# entries: resume an in-progress cherry-pick or rebase conflict after resolving and staging files with git add (finishes git continue, worktree cleanup, stacked Q# SHA remapping, and ledger/queue update).",
                },
                git: {
                    type: "boolean",
                    description: "For Q# entries: manage Git state (default true — cherry-pick/cleanup on accept, drop worktree or excise commits via reset/rebase on dismiss/reverted=true; pass false for ledger-only ops such as historical backfill).",
                },
                problem_id: { type: "string", description: "Override target problem ID (P#) when promoting a Q# entry." },
                name: { type: "string", description: "Override problem title when promoting a Q# entry." },
                what: { type: "string", description: "Override what was tried when promoting a Q# entry." },
                predicted: { type: "string", description: "Override predicted outcome when promoting a Q# entry." },
                observed: { type: "string", description: "Observed outcome (required when promoting a Q# awaiting feedback)." },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict (required when promoting a Q# awaiting feedback).",
                },
                reverted: { type: "boolean", description: "Override reverted flag when promoting a Q# entry." },
                reopen: { type: "boolean", description: "Unarchive an archived target problem when promoting a Q# entry." },
                files: { type: "array", items: { type: "string" }, description: "Override or append file paths when promoting Q#." },
                evidence: { type: "array", items: { type: "string" }, description: "Override or append evidence paths when promoting Q#." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to append when promoting Q#." },
                harness: { type: "string", description: "Override harness tag when promoting Q#." },
                model: { type: "string", description: "Override model tag when promoting Q#." },
                timestamp: { type: "string", description: "Override ISO-8601 timestamp when promoting Q#." },
                strict: { type: "boolean", description: "For skill promotion: fail if undocumented tools remain even in warn/off mode." },
                json: { type: "boolean", description: "For skill promotion: return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "archive",
        description: "Coordinator (or solo agent) tool: archive an obsolete or no-longer-applicable problem out of default briefings " +
            "(keep active fixed problems visible unless obsolete), or restore it by passing archived=false.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Problem ID (P#)." },
                archived: { type: "boolean", description: "True to archive (default), false to unarchive." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "consolidate",
        description: "Coordinator (or solo agent) tool: non-destructively generalize multiple problems or re-scope a single drifted problem into a new active P#. " +
            "Deterministically merges attempts chronologically and unions tags/aka while archiving sources intact with superseded_by pointing to the new ID.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                sources: {
                    type: "array",
                    items: { type: "string" },
                    description: 'One or more source problem IDs (e.g. ["P1", "P3"] or ["P1"] to re-scope) to supersede and archive.',
                },
                name: { type: "string", description: "Generalized or updated problem title for the new active entry." },
                tags: { type: "array", items: { type: "string" }, description: "Optional extra tags to union with source tags." },
            },
            required: ["cwd", "sources", "name"],
        },
    },
    {
        name: "init",
        description: "Create or reconfigure .sim/ (without force, merges passed options into existing .sim/config.json and preserves any existing ledger), " +
            "sync the static pointer block into sync_targets (creating missing files), warn on undocumented tools, and optionally insert a fenced staged pre-commit check into existing POSIX shell hooks.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                project_name: { type: "string", description: "Project name stored in .sim/config.json (default: directory basename)." },
                tools_dir: { type: "string", description: 'Helper scripts directory (default "tools"; "" disables tool check).' },
                skills_dir: { type: "string", description: 'Tool skills directory (default ".agents/skills").' },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: "Tool check mode (default enforce)." },
                tools_ignore: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Filename glob patterns in tools_dir to ignore during tool checks (e.g. ["common_*"]).',
                },
                summary_budget_chars: { type: "integer", description: "Char budget before summary switches to 1-line index (default 16000)." },
                vcs_mode: {
                    type: "string",
                    enum: [...VCS_MODES],
                    description: 'Commit .sim/ ("tracked", default) or exclude via .git/info/exclude without touching .gitignore ("local").',
                },
                sync_targets: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Relative instruction file paths to sync the static pointer block into (default ["AGENTS.md"]).',
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Idempotently insert the staged pre-commit tool check into the repo pre-commit hook (preserves existing POSIX shell hooks; rejects non-shell hooks).",
                },
                force: { type: "boolean", description: "Reset config to defaults (+ passed options); never overwrites ledger." },
            },
            required: ["cwd"],
        },
    },
];
export const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
