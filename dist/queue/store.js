import * as fs from "node:fs";
import { queuePath } from "../config/constants.js";
import { SimError } from "../core/errors.js";
import { readJson, writeJson } from "../core/fs.js";
import { COMMIT_SHA_RE } from "../core/git.js";
import { isPlainObject, isStrictInt, oneLine } from "../core/utils.js";
import {} from "../git/types.js";
import { canonicalId } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import { QUEUE_VERSION } from "./types.js";
const QUEUE_ID_RE = /^\s*[Qq]\s*(\d+)\s*$/;
export function isQueueId(text) {
    const m = QUEUE_ID_RE.exec(String(text));
    const num = m ? Number(m[1]) : 0;
    return Boolean(m && Number.isInteger(num) && num > 0);
}
export function canonicalQueueId(text) {
    const m = QUEUE_ID_RE.exec(String(text));
    const num = m ? Number(m[1]) : 0;
    if (!m || !Number.isInteger(num) || num <= 0) {
        throw new SimError(`invalid queue id ${JSON.stringify(text)} (expected Q<number>)`);
    }
    return `Q${num}`;
}
export function queueIdNum(qid) {
    const m = QUEUE_ID_RE.exec(qid);
    return m ? Number(m[1]) : 0;
}
export function newQueue() {
    return {
        version: QUEUE_VERSION,
        next_id: 1,
        items: [],
    };
}
export function normalizeQueue(data) {
    if (!isPlainObject(data)) {
        throw new SimError("queue.json must contain a JSON object");
    }
    const version = data.version === undefined ? QUEUE_VERSION : data.version;
    if (!isStrictInt(version) || version < 1 || version > QUEUE_VERSION) {
        throw new SimError(`queue.json version ${JSON.stringify(version)} is unsupported (expected 1..${QUEUE_VERSION})`);
    }
    const rawItems = data.items === undefined ? [] : data.items;
    if (!Array.isArray(rawItems)) {
        throw new SimError("queue.json 'items' must be a list");
    }
    const items = [];
    for (const raw of rawItems) {
        if (!isPlainObject(raw) || raw.id === undefined) {
            throw new SimError("every queued item needs an 'id'");
        }
        const id = canonicalQueueId(raw.id);
        const item = {
            id,
            what: typeof raw.what === "string" ? raw.what : "",
            files: Array.isArray(raw.files) ? raw.files.map((f) => String(f)) : [],
            evidence: Array.isArray(raw.evidence) ? raw.evidence.map((e) => String(e)) : [],
            tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t)) : [],
            harness: typeof raw.harness === "string" ? raw.harness : "",
            model: typeof raw.model === "string" ? raw.model : "",
            timestamp: typeof raw.timestamp === "string" ? raw.timestamp : "",
        };
        if (typeof raw.problem_id === "string" && raw.problem_id.trim()) {
            item.problem_id = canonicalId(raw.problem_id);
        }
        if (typeof raw.name === "string" && raw.name.trim()) {
            item.name = oneLine(raw.name);
        }
        if (typeof raw.predicted === "string" && raw.predicted.trim()) {
            item.predicted = raw.predicted.trim();
        }
        if (typeof raw.observed === "string" && raw.observed.trim()) {
            item.observed = raw.observed.trim();
        }
        if (raw.verdict !== undefined && raw.verdict !== null && raw.verdict !== "") {
            if (!isVerdict(raw.verdict)) {
                throw new SimError(`${id}: 'verdict' must be one of ${VERDICTS.join(", ")}`);
            }
            item.verdict = raw.verdict;
        }
        if (typeof raw.reverted === "boolean") {
            item.reverted = raw.reverted;
        }
        if (typeof raw.reopen === "boolean" && raw.reopen) {
            item.reopen = true;
        }
        if (typeof raw.worktree === "string" && raw.worktree.trim()) {
            item.worktree = raw.worktree.trim();
        }
        if (typeof raw.branch === "string" && raw.branch.trim()) {
            item.branch = raw.branch.trim();
        }
        if (typeof raw.base_commit === "string" && raw.base_commit.trim()) {
            const sha = raw.base_commit.trim();
            if (!COMMIT_SHA_RE.test(sha)) {
                throw new SimError(`${id}: 'base_commit' must be a valid hex commit hash, got ${JSON.stringify(raw.base_commit)}`);
            }
            item.base_commit = sha.toLowerCase();
        }
        if (typeof raw.tip_commit === "string" && raw.tip_commit.trim()) {
            const sha = raw.tip_commit.trim();
            if (!COMMIT_SHA_RE.test(sha)) {
                throw new SimError(`${id}: 'tip_commit' must be a valid hex commit hash, got ${JSON.stringify(raw.tip_commit)}`);
            }
            item.tip_commit = sha.toLowerCase();
        }
        if (isPlainObject(raw.pending_git_op)) {
            const op = raw.pending_git_op;
            if ((op.kind === "cherry-pick" || op.kind === "rebase") &&
                typeof op.target_dir === "string" &&
                typeof op.head_before === "string" &&
                typeof op.tip_commit === "string" &&
                typeof op.dismiss === "boolean") {
                item.pending_git_op = {
                    kind: op.kind,
                    target_dir: op.target_dir,
                    head_before: op.head_before,
                    ...(typeof op.base_commit === "string" ? { base_commit: op.base_commit } : {}),
                    tip_commit: op.tip_commit,
                    ...(Array.isArray(op.dropped_commits) ? { dropped_commits: op.dropped_commits.map((s) => String(s)) } : {}),
                    ...(Array.isArray(op.old_after) ? { old_after: op.old_after.map((s) => String(s)) } : {}),
                    dismiss: op.dismiss,
                    ...(isPlainObject(op.overrides) ? { overrides: op.overrides } : {}),
                };
            }
        }
        items.push(item);
    }
    const ids = items.map((x) => x.id);
    if (ids.length !== new Set(ids).size) {
        throw new SimError("queue.json contains duplicate queue ids");
    }
    const used = ids.map(queueIdNum);
    const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
    return {
        version: QUEUE_VERSION,
        next_id: Math.max(nxt, 1, ...used.map((u) => u + 1)),
        items,
    };
}
export function loadQueue(root) {
    const qp = queuePath(root);
    if (!fs.existsSync(qp)) {
        return newQueue();
    }
    return normalizeQueue(readJson(qp));
}
export function saveQueue(root, queue) {
    const qp = queuePath(root);
    if (queue.items.length === 0) {
        try {
            fs.unlinkSync(qp);
        }
        catch (err) {
            if (err.code !== "ENOENT") {
                throw err;
            }
        }
        return;
    }
    writeJson(qp, queue);
}
export function getQueueItem(queue, qid) {
    const id = canonicalQueueId(qid);
    const found = queue.items.find((x) => x.id === id);
    if (!found) {
        throw new SimError(`unknown queued entry ${id}`);
    }
    return found;
}
export function removeQueueItem(queue, qid) {
    const id = canonicalQueueId(qid);
    const idx = queue.items.findIndex((x) => x.id === id);
    if (idx === -1) {
        throw new SimError(`unknown queued entry ${id}`);
    }
    const [removed] = queue.items.splice(idx, 1);
    return removed;
}
export function applyQueueRemap(queue, remapped) {
    if (!remapped || remapped.size === 0)
        return;
    for (const item of queue.items) {
        const upd = remapped.get(item.id);
        if (!upd)
            continue;
        if (upd.base_commit !== undefined)
            item.base_commit = upd.base_commit;
        if (upd.tip_commit !== undefined)
            item.tip_commit = upd.tip_commit;
    }
}
