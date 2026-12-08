import { SimError } from "../core/errors.js";
import { COMMIT_SHA_RE } from "../core/git.js";
import { brief, cleanList, cleanPaths, nowIso, oneLine } from "../core/utils.js";
import { canonicalId, normalizeName } from "../ledger/store.js";
import { BRIEFING_FIELD_LIMIT, isVerdict, SOFT_LIMIT_CHARS, VERDICT_MARK, VERDICTS, } from "../ledger/types.js";
import { queueIdNum } from "./store.js";
import { PENDING_QUEUE_HEADING, } from "./types.js";
export function enqueueAttempt(queue, input) {
    const hasPid = input.pid !== undefined && input.pid.trim() !== "";
    const hasName = input.name !== undefined && input.name.trim() !== "";
    if (hasPid && hasName) {
        throw new SimError("pass either 'id' or 'name', not both");
    }
    if (!hasPid && !hasName) {
        throw new SimError("one of 'id' or 'name' is required");
    }
    let problemId;
    let name;
    if (hasPid) {
        problemId = canonicalId(input.pid);
    }
    else {
        name = oneLine(input.name);
        if (!normalizeName(name)) {
            throw new SimError("'name' must contain at least one letter or digit");
        }
    }
    const what = (input.what ?? "").trim();
    if (!what) {
        throw new SimError("'what' is required and must be non-empty");
    }
    const predicted = (input.predicted ?? "").trim();
    const observed = (input.observed ?? "").trim();
    let verdict;
    if (input.verdict !== undefined && input.verdict !== "") {
        if (!isVerdict(input.verdict)) {
            throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(input.verdict)}`);
        }
        verdict = input.verdict;
    }
    let ts = input.now || nowIso();
    if (input.timestamp !== undefined && input.timestamp.trim() !== "") {
        const rawTs = input.timestamp.trim();
        if (Number.isNaN(Date.parse(rawTs))) {
            throw new SimError(`'timestamp' must be a valid ISO timestamp, got ${JSON.stringify(input.timestamp)}`);
        }
        ts = rawTs;
    }
    const warnings = [];
    for (const [field, val] of [
        ["what", what],
        ...(predicted ? [["predicted", predicted]] : []),
        ...(observed ? [["observed", observed]] : []),
    ]) {
        if (val.length > SOFT_LIMIT_CHARS) {
            warnings.push(`'${field}' is ${val.length} chars (> ${SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and put raw logs/diffs in evidence files`);
        }
    }
    const worktree = (input.worktree ?? "").trim();
    const branch = (input.branch ?? "").trim();
    const baseCommit = (input.base_commit ?? "").trim();
    const tipCommit = (input.tip_commit ?? "").trim();
    if (baseCommit && !COMMIT_SHA_RE.test(baseCommit)) {
        throw new SimError(`'base_commit' must be a valid hex commit hash, got ${JSON.stringify(input.base_commit)}`);
    }
    if (tipCommit && !COMMIT_SHA_RE.test(tipCommit)) {
        throw new SimError(`'tip_commit' must be a valid hex commit hash, got ${JSON.stringify(input.tip_commit)}`);
    }
    const id = `Q${queue.next_id}`;
    queue.next_id += 1;
    const item = {
        id,
        ...(problemId ? { problem_id: problemId } : {}),
        ...(name ? { name } : {}),
        what,
        ...(predicted ? { predicted } : {}),
        ...(observed ? { observed } : {}),
        ...(verdict ? { verdict } : {}),
        ...(input.reverted !== undefined ? { reverted: Boolean(input.reverted) } : {}),
        ...(input.reopen ? { reopen: true } : {}),
        files: cleanPaths(input.files),
        evidence: cleanPaths(input.evidence),
        tags: cleanList(input.tags),
        harness: (input.harness ?? "").trim(),
        model: (input.model ?? "").trim(),
        timestamp: ts,
        ...(worktree ? { worktree } : {}),
        ...(branch ? { branch } : {}),
        ...(baseCommit ? { base_commit: baseCommit.toLowerCase() } : {}),
        ...(tipCommit ? { tip_commit: tipCommit.toLowerCase() } : {}),
    };
    queue.items.push(item);
    return { item, warnings };
}
function formatCommitRange(item) {
    if (item.base_commit && item.tip_commit) {
        return `${item.base_commit.slice(0, 7)}..${item.tip_commit.slice(0, 7)}`;
    }
    if (item.tip_commit) {
        return item.tip_commit.slice(0, 7);
    }
    if (item.base_commit) {
        return `${item.base_commit.slice(0, 7)}..`;
    }
    return "";
}
export function renderQueueSummary(queue) {
    if (queue.items.length === 0)
        return [];
    const lines = [PENDING_QUEUE_HEADING];
    const sorted = [...queue.items].sort((a, b) => queueIdNum(a.id) - queueIdNum(b.id));
    for (const item of sorted) {
        const target = item.problem_id ? `-> ${item.problem_id}` : `new: ${brief(item.name ?? "", BRIEFING_FIELD_LIMIT)}`;
        const state = item.verdict ? `${VERDICT_MARK[item.verdict]} ${item.verdict}` : "awaiting feedback";
        const flags = item.reverted ? " (reverted)" : "";
        const detail = item.observed
            ? ` | observed: ${brief(item.observed, BRIEFING_FIELD_LIMIT)}`
            : item.predicted
                ? ` | predicted: ${brief(item.predicted, BRIEFING_FIELD_LIMIT)}`
                : "";
        const range = formatCommitRange(item);
        const gitBits = [item.branch ? brief(item.branch, 60) : "", range].filter(Boolean).join(" ");
        const gitSuffix = gitBits ? ` | git: ${gitBits}` : "";
        const conflictSuffix = item.pending_git_op ? ` | conflict pending: ${item.pending_git_op.kind}` : "";
        lines.push(`- **${item.id}** [${target} | ${state}${flags}]: ${brief(item.what, BRIEFING_FIELD_LIMIT)}${detail}${gitSuffix}${conflictSuffix}`);
    }
    return lines;
}
export function renderQueueShow(item) {
    const target = item.problem_id ? `-> ${item.problem_id}` : item.name ?? "(unnamed)";
    const state = item.verdict ? item.verdict : "awaiting feedback";
    const flags = item.reverted ? " (reverted)" : "";
    const lines = [`${item.id} [queued | ${state}${flags}] ${target}`];
    if (item.tags.length > 0) {
        lines.push(`tags: ${item.tags.join(", ")}`);
    }
    const provParts = [];
    if (item.harness)
        provParts.push(`harness=${item.harness}`);
    if (item.model)
        provParts.push(`model=${item.model}`);
    const prov = provParts.length > 0 ? "  " + provParts.join(" ") : "";
    lines.push(`queued: ${item.timestamp || ""}${prov}`.trimEnd());
    const gitParts = [];
    if (item.branch)
        gitParts.push(`branch=${item.branch}`);
    if (item.base_commit)
        gitParts.push(`base=${item.base_commit}`);
    if (item.tip_commit)
        gitParts.push(`tip=${item.tip_commit}`);
    if (gitParts.length > 0) {
        lines.push(`git: ${gitParts.join(" ")}`);
    }
    if (item.worktree) {
        lines.push(`worktree: ${item.worktree}`);
    }
    if (item.pending_git_op) {
        lines.push(`pending_git_op: ${item.pending_git_op.kind} (resolve conflicts, git add, then run promote ${item.id} --continue)`);
    }
    if (item.reopen) {
        lines.push("reopen: true");
    }
    lines.push(`what: ${item.what}`);
    if (item.predicted) {
        lines.push(`predicted: ${item.predicted}`);
    }
    if (item.observed) {
        lines.push(`observed: ${item.observed}`);
    }
    if (item.files.length > 0) {
        lines.push(`files: ${item.files.join(", ")}`);
    }
    if (item.evidence.length > 0) {
        lines.push(`evidence: ${item.evidence.join(", ")}`);
    }
    return lines.join("\n") + "\n";
}
