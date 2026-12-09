import { TOOL_GATE_MODES, VCS_MODES } from "../config.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { DEFAULT_QUEUE_RULE } from "../ledger/render.js";
import { VERDICTS } from "../ledger/types.js";
import { PROPOSE_ACTIONS } from "../proposals.js";
export const SIM_TOOL_NAMES = [
    "summary",
    "find",
    "check_tools",
    "queue",
    "promote",
    "propose",
    "select",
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
        description: "Pull the SIM briefing of accepted problems, switching to a 1-line index when over budget. " +
            "Call at task start and after compaction. Pending Q# entries are hidden by default; coordinators pass include_queue=true to review them.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags, case-insensitive.",
                },
                budget: { type: "integer", description: "Char budget override before switching to a 1-line index." },
                include_queue: {
                    type: "boolean",
                    description: "Coordinator option: include pending Q# entries awaiting review or feedback.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: "Search accepted SIM problems, or pass id for exact P# or Q# details including attempt history, files, evidence, and lineage.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact P# or Q# ID, or comma-separated IDs like "P1,P3", for full details. Cannot combine with query, tags, or verdicts.',
                },
                query: { type: "string", description: "Space-separated search terms; all must match." },
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags, case-insensitive.",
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
        description: "Read-only check verifying each script or tool directory in tools_dir has a matching <skills_dir>/<stem>/SKILL.md " +
            "with valid name and description frontmatter, and reporting pending, invalid, or orphan drafts in .sim/skill-drafts/.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                staged: { type: "boolean", description: "Inspect only staged files under tools_dir." },
                strict: { type: "boolean", description: "Fail on undocumented tools even in warn or off mode." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "queue",
        description: "Queue a candidate Q# problem fix, failed approach, or experiment for coordinator review or delayed feedback. " +
            "Omit observed and verdict when awaiting feedback; later accept into .sim/ledger.json or dismiss via promote. Pass either id or name.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Existing P# problem ID; mutually exclusive with name." },
                name: { type: "string", description: "Title for a new or normalized-match problem; mutually exclusive with id." },
                what: { type: "string", description: "1-2 sentence summary of what was tried and why." },
                predicted: { type: "string", description: "Predicted outcome; recommended when awaiting delayed feedback." },
                observed: { type: "string", description: "Observed outcome if already tested locally." },
                verdict: { type: "string", enum: [...VERDICTS], description: "Suggested verdict if already tested locally." },
                reverted: { type: "boolean", description: "Whether changes were reverted." },
                reopen: { type: "boolean", description: "Request reopening an archived problem on promotion." },
                files: { type: "array", items: { type: "string" }, description: "Repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Repo-relative paths to logs, diffs, or captures.",
                },
                tags: { type: "array", items: { type: "string" }, description: "Tags to attach on promotion." },
                harness: { type: "string", description: "Harness audit tag; defaults to SIM_HARNESS." },
                model: { type: "string", description: "Model audit tag; defaults to SIM_MODEL." },
                timestamp: { type: "string", description: "ISO-8601 timestamp." },
                base_commit: {
                    type: "string",
                    description: "Base commit for the change range. Auto-chains from the latest pending Q# in this worktree or the fork point; must be a linear non-merge ancestor of tip_commit.",
                },
                tip_commit: {
                    type: "string",
                    description: "Tip commit for the change range; defaults to HEAD.",
                },
                backfill: {
                    type: "boolean",
                    description: "Mark as a historical or non-code entry with no Git commit range; mutually exclusive with base_commit and tip_commit.",
                },
            },
            required: ["cwd", "what"],
        },
    },
    {
        name: "promote",
        description: "Accept or dismiss queued Q# entries or finalized tool skill drafts. " +
            "For Q# entries, deterministically lands or drops recorded Git commits and commits .sim/ledger.json in tracked mode.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Q# entry ID to accept into .sim/ledger.json or dismiss." },
                skills: { type: "boolean", description: "Promote all valid finalized drafts in .sim/skill-drafts/." },
                skill: { type: "string", description: "Single skill draft stem to promote, or delete when dismiss is true." },
                dismiss: { type: "boolean", description: "Dismiss the specified Q# entry or skill draft instead of promoting." },
                continue: {
                    type: "boolean",
                    description: "Resume an in-progress cherry-pick, rebase, or revert conflict after resolving and staging files with git add.",
                },
                on_pushed: {
                    type: "string",
                    enum: [...ON_PUSHED_MODES],
                    description: "How to drop Q# commits already pushed to @{upstream}: 'revert' adds a revert commit; 'rewrite' resets or rebases local history and requires force-push.",
                },
                problem_id: { type: "string", description: "Override target P# problem ID." },
                name: { type: "string", description: "Override problem title." },
                what: { type: "string", description: "Override what was tried." },
                predicted: { type: "string", description: "Override predicted outcome." },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome without transient Q# references; required when promoting an awaiting-feedback Q#.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict; required when promoting an awaiting-feedback Q#.",
                },
                reverted: { type: "boolean", description: "Override reverted flag." },
                reopen: { type: "boolean", description: "Unarchive an archived target problem on promotion." },
                files: { type: "array", items: { type: "string" }, description: "Override or append file paths." },
                evidence: { type: "array", items: { type: "string" }, description: "Override or append evidence paths." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to append." },
                harness: { type: "string", description: "Override harness tag." },
                model: { type: "string", description: "Override model tag." },
                timestamp: { type: "string", description: "Override ISO-8601 timestamp." },
                strict: { type: "boolean", description: "For skill promotion: fail if undocumented tools remain even in warn or off mode." },
                json: { type: "boolean", description: "For skill promotion: return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "propose",
        description: "Prepare isolated linked-worktree proposal batches with a locked goal, or inspect batch readiness, pending Q# metadata, and diff stats for coordinator and Selector review.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                action: {
                    type: "string",
                    enum: [...PROPOSE_ACTIONS],
                    description: 'Action: "prepare" (default) or "status".',
                },
                goal: {
                    type: "string",
                    description: "Required for prepare: problem statement and constraints locked on the batch for workers and Selector.",
                },
                count: {
                    type: "integer",
                    description: "For prepare: number of linked worktrees to create (2..5, default 3).",
                },
                base_dir: {
                    type: "string",
                    description: "For prepare: parent directory outside the Git repository for created worktrees; defaults to <tmpdir>/sim-propose-<project>-<batch_id>. Pass a disk-backed path for large repos or builds to avoid filling tmpfs.",
                },
                eval_cmd: {
                    type: "string",
                    description: "For prepare: verification or Mock E2E command recorded on the batch.",
                },
                baseline: {
                    type: "string",
                    description: "For prepare: observed failure when running eval_cmd on base_commit before branching.",
                },
                setup_cmd: {
                    type: "string",
                    description: "For prepare: optional per-worktree dependency setup command.",
                },
                batch_id: {
                    type: "string",
                    description: "For status: target proposal batch ID such as B1.",
                },
                json: {
                    type: "boolean",
                    description: "Return JSON output.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "select",
        description: "Pick one winning Q# candidate from a proposal batch or dismiss all candidates. Automatically promotes the winner, records optional falsified entries, dismisses remaining candidates, and cleans up all batch worktrees and branches.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                batch_id: {
                    type: "string",
                    description: "Target proposal batch ID such as B1; optional when only one batch is active.",
                },
                winner: {
                    type: "string",
                    description: "Winning Q# ID from the batch to promote onto the primary branch; mutually exclusive with dismiss_all.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict for winner.",
                },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome for winner without transient Q# references.",
                },
                dismiss_all: {
                    type: "boolean",
                    description: "Dismiss every candidate in the batch and clean up all worktrees; mutually exclusive with winner.",
                },
                falsified: {
                    type: "array",
                    description: "Optional non-winning Q# entries in the batch to record as falsified instead of silently dismissing.",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            id: { type: "string", description: "Non-winning Q# ID from the batch." },
                            observed: {
                                type: "string",
                                description: "Self-contained observed failure reason without transient Q# references.",
                            },
                        },
                        required: ["id", "observed"],
                    },
                },
                json: {
                    type: "boolean",
                    description: "Return JSON output.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "archive",
        description: "Archive an obsolete or no-longer-applicable problem out of default briefings, or pass archived=false to restore it. " +
            "Keep active fixed problems visible unless obsolete.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "P# problem ID." },
                archived: { type: "boolean", description: "Defaults to true to archive; pass false to unarchive." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "consolidate",
        description: "Non-destructively generalize multiple problems or re-scope a drifted problem into a new active P#. " +
            "Merges attempts chronologically, unions tags and aliases, and archives sources with superseded_by pointing to the new ID.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                sources: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Source P# IDs to supersede and archive, e.g. ["P1", "P3"] to merge or ["P1"] to re-scope.',
                },
                name: { type: "string", description: "Generalized or updated problem title for the new active entry." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to union with source tags." },
            },
            required: ["cwd", "sources", "name"],
        },
    },
    {
        name: "init",
        description: "Create or update .sim/config.json without overwriting an existing ledger, sync the SIM pointer block into sync_targets, " +
            "warn on undocumented tools, and optionally install a staged pre-commit check.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                project_name: { type: "string", description: "Project name in .sim/config.json; defaults to directory basename." },
                tools_dir: { type: "string", description: 'Helper scripts directory; defaults to "tools". Pass "" to disable tool checks.' },
                skills_dir: { type: "string", description: 'Tool skills directory; defaults to ".agents/skills".' },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: 'Tool check mode; defaults to "enforce".' },
                tools_ignore: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Filename globs in tools_dir to ignore, e.g. ["common_*"].',
                },
                summary_budget_chars: { type: "integer", description: "Char budget before summary switches to a 1-line index; defaults to 16000." },
                vcs_mode: {
                    type: "string",
                    enum: [...VCS_MODES],
                    description: 'Defaults to "tracked" to commit .sim/; "local" excludes it via .git/info/exclude.',
                },
                sync_targets: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Relative instruction files to sync the SIM pointer block into; defaults to ["AGENTS.md"].',
                },
                queue_rule: {
                    type: "string",
                    description: `Custom text replacing SIM instruction 2 in synced files; pass "" to restore the default: "${DEFAULT_QUEUE_RULE}"`,
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Insert the staged pre-commit tool check into .git/hooks/pre-commit. Preserves POSIX shell hooks and rejects non-shell hooks.",
                },
                force: { type: "boolean", description: "Reset config to defaults plus passed options instead of merging; never overwrites the ledger." },
            },
            required: ["cwd"],
        },
    },
];
export const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
