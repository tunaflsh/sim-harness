import { TOOL_GATE_MODES, VCS_MODES } from "../config.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { DEFAULT_QUEUE_RULE } from "../ledger/render.js";
import { VERDICTS } from "../ledger/types.js";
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
        description: "Pull the SIM briefing of accepted problems, showing full attempts with inline short commit SHAs when within budget or a 1-line index when over budget. " +
            "Call once at task start and after compaction; do not re-call after queueing your own entry or after promote. " +
            "Pending Q# entries are hidden by default; only coordinators reviewing worker or delayed entries need include_queue=true. " +
            "Jump straight to git show <sha> from inline SHAs, or use find for keyword search and enriched P#/Q# details.",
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
                include_queue: {
                    type: "boolean",
                    description: "Coordinator option: include pending Q# entries from workers or awaiting feedback. Solo agents who just called queue do not need this before promote.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: "Search accepted SIM problems by query, tags, verdicts, or include_archived, or pass id for exact P# or Q# details including full attempt history, files, predicted, evidence, lineage, and live Git commit metadata with changed files. " +
            'When summary already showed expanded entries, call find only for relevant IDs whose files or commit details you need, batching multiple IDs as "P1,P3"; do not combine id with query, tags, or verdicts.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact P# or Q# ID, or comma-separated IDs like "P1,P3", for full details (also resolves archived P#s). Mutually exclusive with query, tags, and verdicts.',
                },
                query: { type: "string", description: "Space-separated search terms; all must match. Cannot combine with id." },
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags, case-insensitive. Cannot combine with id.",
                },
                verdicts: {
                    type: "array",
                    items: { type: "string", enum: [...VERDICTS] },
                    description: "Filter to attempts matching any of these verdicts. Cannot combine with id.",
                },
                include_archived: {
                    type: "boolean",
                    description: "Include archived problems in search results (ignored when id is passed).",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "check_tools",
        description: "Read-only check verifying each script or tool subproject in tools_dir has a matching <skills_dir>/<stem>/SKILL.md " +
            "with valid name and description frontmatter, and reporting pending or invalid tool and standalone skill drafts in .sim/skill-drafts/ even when tools_dir is disabled. " +
            "Standalone drafts need no 1:1 tools_dir entry; pair a slim hub skill with split capability skills.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                strict: { type: "boolean", description: "Fail on undocumented tools in tools_dir even in warn or off mode." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "queue",
        description: "Queue a candidate Q# problem fix, failed approach, or experiment into .sim/queue.json without dirtying git status. " +
            "Commit code changes on a linear non-merge commit BEFORE calling queue so promote auto-captures landed commit SHAs. " +
            "Pass backfill=true only for historical or non-code entries, and include commits with the relevant Git commit SHA(s) whenever a historical entry maps to Git commits. " +
            "Pass id for a matching existing P# to avoid duplicates, or name for a new problem, never both. " +
            "Include observed and verdict if already tested locally so promote needs only id; omit both when awaiting delayed feedback.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: "Existing P# problem ID to append to; reuse when an entry in summary matches. Mutually exclusive with name.",
                },
                name: {
                    type: "string",
                    description: "Title for a new problem (only when no existing P# matches); mutually exclusive with id.",
                },
                what: { type: "string", description: "1-2 sentence summary of what was tried and why." },
                predicted: { type: "string", description: "Predicted outcome; recommended when awaiting delayed feedback." },
                observed: {
                    type: "string",
                    description: "Observed outcome if already tested locally (pass with verdict so promote does not need them repeated).",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Evaluated verdict if already tested locally (falsified defaults reverted=true).",
                },
                reverted: {
                    type: "boolean",
                    description: "Whether changes were reverted (defaults to true for falsified, false otherwise).",
                },
                files: { type: "array", items: { type: "string" }, description: "Repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Repo-relative paths to logs, diffs, or captures.",
                },
                commits: {
                    type: "array",
                    items: { type: "string" },
                    description: "Git commit SHA(s) or revisions associated with this attempt; verified against Git when inside a repo. Always pass on backfill=true historical entries that correspond to Git commits.",
                },
                tags: { type: "array", items: { type: "string" }, description: "Tags to attach on promotion." },
                timestamp: { type: "string", description: "ISO-8601 timestamp." },
                base_commit: {
                    type: "string",
                    description: "Base commit for the change range. Omit to auto-chain from the latest pending Q# in this worktree or the fork point; must be a linear non-merge ancestor of tip_commit and cannot combine with backfill.",
                },
                tip_commit: {
                    type: "string",
                    description: "Tip commit for the change range; defaults to HEAD. Cannot combine with backfill.",
                },
                backfill: {
                    type: "boolean",
                    description: "Mark as a historical or non-code entry with no live Git commit range; mutually exclusive with base_commit and tip_commit. Pair with commits when backfilling historical Git commits.",
                },
            },
            required: ["cwd", "what"],
        },
    },
    {
        name: "promote",
        description: "Accept or dismiss a queued Q# entry or finalized tool and standalone skill drafts; solo agents and top-level coordinators only. " +
            "For Q# entries, deterministically lands or drops recorded Git commits and auto-commits .sim/ledger.json in tracked mode—no manual ledger commit or follow-up git status check is needed. " +
            "If observed and verdict were already supplied in queue, call promote with only id without re-running summary. " +
            "Pass exactly one target: id (Q#), skills=true, or skill (<name>).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: "Q# entry ID to accept into .sim/ledger.json or dismiss; mutually exclusive with skills and skill.",
                },
                skills: {
                    type: "boolean",
                    description: "Promote all valid tool and standalone skill drafts in .sim/skill-drafts/; mutually exclusive with id, skill, and dismiss.",
                },
                skill: {
                    type: "string",
                    description: "Single skill draft name to promote, or delete when dismiss is true; works for both tools_dir and standalone skills and is mutually exclusive with id and skills.",
                },
                dismiss: {
                    type: "boolean",
                    description: "Dismiss the specified Q# entry or single skill draft instead of promoting (cannot combine with skills=true).",
                },
                continue: {
                    type: "boolean",
                    description: "Resume an in-progress cherry-pick, rebase, or revert conflict after resolving and staging files with git add. Q# only; cannot combine with skills, skill, or on_pushed.",
                },
                on_pushed: {
                    type: "string",
                    enum: [...ON_PUSHED_MODES],
                    description: "How to drop Q# commits already pushed to @{upstream}: 'revert' adds a revert commit; 'rewrite' resets or rebases local history and requires force-push.",
                },
                problem_id: { type: "string", description: "Override target P# problem ID; mutually exclusive with name." },
                name: { type: "string", description: "Override problem title; mutually exclusive with problem_id." },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome without transient Q# references; omit if already supplied in queue, required for awaiting-feedback Q#.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict; omit if already supplied in queue, required for awaiting-feedback Q#.",
                },
                reverted: { type: "boolean", description: "Override reverted flag." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to append." },
                strict: { type: "boolean", description: "For skill promotion: fail if undocumented tools remain even in warn or off mode." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "propose",
        description: "Prepare isolated linked-worktree proposal batches with a locked goal, or pass status=true to inspect batch readiness, pending Q# metadata, and diff stats. " +
            'Worktrees resolve deterministically from .sim/local.json > .sim/config.json propose_dir, e.g. ".sim/worktrees" for disk-backed large builds inside mounted workspaces > <tmpdir> tmpfs default.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                status: {
                    type: "boolean",
                    description: "Return batch status, pending Q# metadata, and diff stats instead of preparing worktrees. Ignores all other parameters except batch_id.",
                },
                goal: {
                    type: "string",
                    description: "Problem statement and constraints locked on the batch for workers and Selector; required unless status is true.",
                },
                count: {
                    type: "integer",
                    description: "Number of linked worktrees to create (2..5, default 3).",
                },
                eval_cmd: {
                    type: "string",
                    description: "Verification or Mock E2E command recorded on the batch.",
                },
                baseline: {
                    type: "string",
                    description: "Observed failure when running eval_cmd on base_commit before branching.",
                },
                setup_cmd: {
                    type: "string",
                    description: "Optional per-worktree dependency setup command.",
                },
                batch_id: {
                    type: "string",
                    description: "Status-only: target proposal batch ID such as B1.",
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
                tools_dir: {
                    type: "string",
                    description: 'Optional directory for CLI scripts and standalone tool subprojects; defaults to "tools". Pass "" to disable tools_dir coverage checks while keeping .sim/skill-drafts/ promotion enabled.',
                },
                skills_dir: {
                    type: "string",
                    description: 'Skills directory for promoted tool and standalone skills; defaults to ".agents/skills".',
                },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: 'Tool check mode; defaults to "enforce".' },
                tools_ignore: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Entry globs in tools_dir to ignore, e.g. ["common_*", "docs-site"].',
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
                tool_rule: {
                    type: "string",
                    description: 'Custom text replacing SIM instruction 3 in synced files to match repo runtime tooling conventions; pass "" to restore the default.',
                },
                propose_dir: {
                    type: "string",
                    description: 'Portable worktree root for propose: ".sim/worktrees" for large builds that overflow tmpfs, or "" to reset to tmpfs default. Use .sim/local.json for machine-specific external mounts.',
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Insert the staged pre-commit tool check into .git/hooks/pre-commit. Preserves POSIX shell hooks and rejects non-shell hooks.",
                },
            },
            required: ["cwd"],
        },
    },
];
export const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
