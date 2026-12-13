import * as fs from "node:fs";
import * as path from "node:path";
import { SIM_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { readJson, writeJson } from "../core/fs.js";
import { COMMIT_SHA_RE } from "../core/git.js";
import { isPlainObject, isStrictInt } from "../core/utils.js";
import { isVerdict, LEDGER_VERSION } from "./types.js";
export const LEDGER_FILE = "ledger.json";
const ID_RE = /^\s*[Pp]?\s*(\d+)\s*$/;
export function ledgerPath(root) {
    return path.join(root, SIM_DIR, LEDGER_FILE);
}
/**
 * Deterministic dedup key: lowercase, strip non-alphanumeric punctuation,
 * collapse whitespace.
 */
export function normalizeName(name) {
    return name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
}
export function canonicalId(text) {
    const m = ID_RE.exec(String(text));
    const num = m ? Number(m[1]) : 0;
    if (!m || !Number.isSafeInteger(num) || num <= 0) {
        throw new SimError(`invalid problem id ${JSON.stringify(text)} (expected P<number>)`);
    }
    return `P${num}`;
}
export function idNum(pid) {
    const m = ID_RE.exec(pid);
    return m ? Number(m[1]) : 0;
}
export function newLedger() {
    return {
        version: LEDGER_VERSION,
        next_id: 1,
        problems: [],
    };
}
function normalizeAttempt(raw, fallbackNum) {
    const a = isPlainObject(raw) ? raw : {};
    const what = typeof a.what === "string" ? a.what : "";
    const verdict = isVerdict(a.verdict) ? a.verdict : "falsified";
    const attempt = {
        attempt: isStrictInt(a.attempt) && a.attempt > 0 ? a.attempt : fallbackNum,
        what,
        observed: typeof a.observed === "string" ? a.observed : "",
        verdict,
        reverted: typeof a.reverted === "boolean" ? a.reverted : false,
        files: Array.isArray(a.files) ? a.files.map((f) => String(f)) : [],
        evidence: Array.isArray(a.evidence) ? a.evidence.map((e) => String(e)) : [],
        timestamp: typeof a.timestamp === "string" ? a.timestamp : "",
    };
    if (Array.isArray(a.commits)) {
        const commits = [];
        for (const c of a.commits) {
            const trimmed = String(c).trim();
            if (!trimmed)
                continue;
            const norm = COMMIT_SHA_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
            if (!commits.includes(norm)) {
                commits.push(norm);
            }
        }
        if (commits.length > 0) {
            attempt.commits = commits;
        }
    }
    if (typeof a.predicted === "string" && a.predicted.trim()) {
        attempt.predicted = a.predicted.trim();
    }
    if (typeof a.origin === "string" && a.origin.trim()) {
        attempt.origin = a.origin.trim();
    }
    return attempt;
}
export function normalizeLedger(data) {
    if (!isPlainObject(data)) {
        throw new SimError("ledger.json must contain a JSON object");
    }
    const led = newLedger();
    const version = data.version === undefined ? LEDGER_VERSION : data.version;
    if (!isStrictInt(version) || version < 1 || version > LEDGER_VERSION) {
        throw new SimError(`ledger.json version ${JSON.stringify(version)} is unsupported (expected 1..${LEDGER_VERSION})`);
    }
    const rawProblems = data.problems === undefined ? [] : data.problems;
    if (!Array.isArray(rawProblems)) {
        throw new SimError("ledger.json 'problems' must be a list");
    }
    const clean = [];
    for (const raw of rawProblems) {
        if (!isPlainObject(raw) || raw.id === undefined) {
            throw new SimError("every ledger problem needs an 'id'");
        }
        const id = canonicalId(raw.id);
        let archived = false;
        if (raw.archived !== undefined) {
            if (typeof raw.archived !== "boolean") {
                throw new SimError(`${id}: 'archived' must be a boolean`);
            }
            archived = raw.archived;
        }
        const tags = raw.tags === undefined ? [] : raw.tags;
        if (!Array.isArray(tags)) {
            throw new SimError(`${id}: 'tags' must be a list`);
        }
        const attempts = raw.attempts === undefined ? [] : raw.attempts;
        if (!Array.isArray(attempts)) {
            throw new SimError(`${id}: 'attempts' must be a list`);
        }
        const updatedAt = typeof raw.updated_at === "string"
            ? raw.updated_at
            : typeof raw.opened_at === "string"
                ? raw.opened_at
                : "";
        const prob = {
            id,
            name: typeof raw.name === "string" ? raw.name : id,
            archived,
            tags: tags.map((t) => String(t)),
            updated_at: updatedAt,
            attempts: attempts.map((a, idx) => normalizeAttempt(a, idx + 1)),
        };
        if (Array.isArray(raw.aka) && raw.aka.length > 0) {
            prob.aka = raw.aka.map((x) => String(x));
        }
        if (Array.isArray(raw.supersedes) && raw.supersedes.length > 0) {
            prob.supersedes = raw.supersedes.map((x) => canonicalId(x));
        }
        if (typeof raw.superseded_by === "string" && raw.superseded_by.trim()) {
            prob.superseded_by = canonicalId(raw.superseded_by);
        }
        clean.push(prob);
    }
    const ids = clean.map((p) => p.id);
    if (ids.length !== new Set(ids).size) {
        throw new SimError("ledger.json contains duplicate problem ids");
    }
    const used = ids.map(idNum);
    const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
    led.problems = clean;
    led.next_id = Math.max(nxt, 1, ...used.map((u) => u + 1));
    led.version = LEDGER_VERSION;
    return led;
}
export function loadLedger(root) {
    const lp = ledgerPath(root);
    if (!fs.existsSync(lp)) {
        return newLedger();
    }
    return normalizeLedger(readJson(lp));
}
function serializeAttempt(a) {
    return {
        attempt: a.attempt,
        what: a.what,
        ...(a.predicted ? { predicted: a.predicted } : {}),
        observed: a.observed,
        verdict: a.verdict,
        ...(a.reverted ? { reverted: true } : {}),
        ...(a.files.length > 0 ? { files: a.files } : {}),
        ...(a.evidence.length > 0 ? { evidence: a.evidence } : {}),
        ...(a.commits && a.commits.length > 0 ? { commits: a.commits } : {}),
        timestamp: a.timestamp,
        ...(a.origin ? { origin: a.origin } : {}),
    };
}
function serializeProblem(p) {
    return {
        id: p.id,
        name: p.name,
        ...(p.archived ? { archived: true } : {}),
        ...(p.tags.length > 0 ? { tags: p.tags } : {}),
        updated_at: p.updated_at,
        attempts: p.attempts.map(serializeAttempt),
        ...(p.aka && p.aka.length > 0 ? { aka: p.aka } : {}),
        ...(p.supersedes && p.supersedes.length > 0 ? { supersedes: p.supersedes } : {}),
        ...(p.superseded_by ? { superseded_by: p.superseded_by } : {}),
    };
}
export function saveLedger(root, ledger) {
    writeJson(ledgerPath(root), {
        version: ledger.version,
        next_id: ledger.next_id,
        problems: ledger.problems.map(serializeProblem),
    });
}
export function resolveId(ledger, pid) {
    const asked = canonicalId(pid);
    if (!ledger.problems.some((p) => p.id === asked)) {
        throw new SimError(`unknown problem ${asked}`);
    }
    return asked;
}
export function getProblem(ledger, pid) {
    const real = resolveId(ledger, pid);
    const found = ledger.problems.find((p) => p.id === real);
    if (!found) {
        throw new SimError(`unknown problem ${canonicalId(pid)}`);
    }
    return found;
}
export function problemMatchesName(p, key) {
    return normalizeName(p.name) === key || (p.aka ?? []).some((a) => normalizeName(a) === key);
}
export function findByName(ledger, name) {
    const key = normalizeName(name);
    if (!key) {
        return null;
    }
    // Prefer active problems over archived ones, and non-superseded over superseded.
    for (const p of ledger.problems) {
        if (!p.archived && problemMatchesName(p, key))
            return p;
    }
    for (const p of ledger.problems) {
        if (p.archived && !p.superseded_by && problemMatchesName(p, key))
            return p;
    }
    for (const p of ledger.problems) {
        if (p.archived && p.superseded_by && problemMatchesName(p, key))
            return p;
    }
    return null;
}
