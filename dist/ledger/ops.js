import { SimError } from "../core/errors.js";
import { cleanList, cleanPaths, nowIso, oneLine } from "../core/utils.js";
import { findByName, getProblem, idNum, normalizeName, problemMatchesName, resolveId, } from "./store.js";
import { isVerdict, SOFT_LIMIT_CHARS, VERDICTS, } from "./types.js";
export const REQUIRED_TEXT_FIELDS = ["what", "observed"];
export function collectFieldLengthWarnings(fields) {
    const warnings = [];
    for (const [field, text] of fields) {
        if (text.length > SOFT_LIMIT_CHARS) {
            warnings.push(`'${field}' is ${text.length} chars (> ${SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and ` +
                "put raw logs/diffs in evidence files");
        }
    }
    return warnings;
}
function touch(problem, now) {
    problem.updated_at = now;
}
/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint unless `reopen: true`.
 */
export function logAttempt(ledger, input) {
    let now;
    if (input.timestamp !== undefined) {
        const trimmed = typeof input.timestamp === "string" ? input.timestamp.trim() : "";
        if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
            throw new SimError("'timestamp' must be a valid ISO timestamp string");
        }
        now = trimmed;
    }
    else {
        now = input.now || nowIso();
    }
    if (!isVerdict(input.verdict)) {
        throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(input.verdict)}`);
    }
    const requiredTexts = {
        what: input.what,
        observed: input.observed,
    };
    for (const k of REQUIRED_TEXT_FIELDS) {
        const v = requiredTexts[k];
        if (typeof v !== "string" || !v.trim()) {
            throw new SimError(`'${k}' is required and must be non-empty (only evaluated attempts are logged)`);
        }
    }
    if (input.predicted !== undefined && typeof input.predicted !== "string") {
        throw new SimError("'predicted' must be a string");
    }
    const predictedTrimmed = typeof input.predicted === "string" ? input.predicted.trim() : "";
    if (input.pid !== undefined && input.name !== undefined) {
        throw new SimError("pass either 'id' or 'name', not both");
    }
    if (input.pid === undefined && (input.name === undefined || !normalizeName(input.name))) {
        throw new SimError("pass 'id' (P#) for an existing problem or a non-empty 'name' (with letters/digits)");
    }
    const warnings = collectFieldLengthWarnings([
        ["what", requiredTexts.what.trim()],
        ...(predictedTrimmed ? [["predicted", predictedTrimmed]] : []),
        ["observed", requiredTexts.observed.trim()],
    ]);
    let created = false;
    let reopened = false;
    let problem;
    if (input.pid !== undefined) {
        problem = getProblem(ledger, input.pid);
    }
    else {
        const existing = findByName(ledger, input.name);
        if (existing) {
            problem = existing;
        }
        else {
            const newId = `P${ledger.next_id}`;
            ledger.next_id += 1;
            problem = {
                id: newId,
                name: oneLine(input.name),
                archived: false,
                tags: [],
                opened_at: now,
                updated_at: now,
                attempts: [],
            };
            ledger.problems.push(problem);
            created = true;
        }
    }
    if (!created && problem.archived) {
        if (!input.reopen) {
            if (problem.superseded_by) {
                throw new SimError(`${problem.id} is archived (superseded by ${problem.superseded_by}); log against ${problem.superseded_by} or pass reopen (--reopen / reopen: true)`);
            }
            throw new SimError(`${problem.id} is archived; pass reopen (--reopen / reopen: true) to log against and unarchive it (or unarchive ${problem.id} first)`);
        }
        problem.archived = false;
        delete problem.superseded_by;
        reopened = true;
    }
    const maxAttempt = problem.attempts.reduce((mx, a) => Math.max(mx, a.attempt ?? 0), 0);
    const reverted = input.reverted !== undefined ? Boolean(input.reverted) : input.verdict === "falsified";
    const attempt = {
        attempt: maxAttempt + 1,
        what: requiredTexts.what.trim(),
        ...(predictedTrimmed ? { predicted: predictedTrimmed } : {}),
        observed: requiredTexts.observed.trim(),
        verdict: input.verdict,
        reverted,
        files: cleanPaths(input.files),
        evidence: cleanPaths(input.evidence),
        harness: (input.harness ?? "").trim(),
        model: (input.model ?? "").trim(),
        timestamp: now,
    };
    problem.attempts.push(attempt);
    for (const t of cleanList(input.tags)) {
        if (!problem.tags.includes(t)) {
            problem.tags.push(t);
        }
    }
    if (!problem.opened_at || now < problem.opened_at) {
        problem.opened_at = now;
    }
    if (!problem.updated_at || now > problem.updated_at) {
        touch(problem, now);
    }
    return { problem, attempt, created, reopened, warnings };
}
export function setArchived(ledger, pid, archived, now) {
    const problem = getProblem(ledger, pid);
    if (problem.archived === archived) {
        return { problem, changed: false };
    }
    problem.archived = archived;
    if (!archived) {
        delete problem.superseded_by;
    }
    touch(problem, now || nowIso());
    return { problem, changed: true };
}
export function archiveProblem(ledger, pid, now) {
    return setArchived(ledger, pid, true, now);
}
export function unarchiveProblem(ledger, pid, now) {
    return setArchived(ledger, pid, false, now);
}
/**
 * Non-destructively generalize or re-scope one or more existing problems into a new active problem.
 * All source attempts and metadata are merged deterministically; source problems remain intact on
 * disk, marked `archived: true` with `superseded_by` pointing to the new problem.
 */
export function consolidateProblems(ledger, input) {
    const ts = input.now || nowIso();
    const title = oneLine(input.name);
    const titleKey = normalizeName(title);
    if (!title || !titleKey) {
        throw new SimError("'name' must contain at least one letter or digit");
    }
    if (!Array.isArray(input.sources) || input.sources.length === 0) {
        throw new SimError("'sources' must contain at least one problem ID");
    }
    const sourceIds = [];
    const sourceSet = new Set();
    const sourceProblems = [];
    for (const raw of input.sources) {
        const id = resolveId(ledger, raw);
        if (sourceSet.has(id)) {
            throw new SimError(`duplicate source problem ${id}`);
        }
        const prob = getProblem(ledger, id);
        if (prob.superseded_by) {
            throw new SimError(`${prob.id} was already superseded by ${prob.superseded_by}; consolidate ${prob.superseded_by} instead`);
        }
        sourceSet.add(id);
        sourceIds.push(id);
        sourceProblems.push(prob);
    }
    for (const p of ledger.problems) {
        if (!p.archived && !sourceSet.has(p.id) && problemMatchesName(p, titleKey)) {
            throw new SimError(`name matches existing active problem ${p.id}; include ${p.id} in sources or choose a distinct name`);
        }
    }
    const tagged = [];
    let order = 0;
    for (const s of sourceProblems) {
        s.attempts.forEach((a, idx) => {
            const copied = {
                ...a,
                files: [...(a.files ?? [])],
                evidence: [...(a.evidence ?? [])],
            };
            if (!copied.origin) {
                copied.origin = `${s.id}#${a.attempt ?? idx + 1}`;
            }
            tagged.push({ ts: copied.timestamp || "", order: order++, attempt: copied });
        });
    }
    tagged.sort((a, b) => {
        if (a.ts !== b.ts)
            return a.ts < b.ts ? -1 : 1;
        return a.order - b.order;
    });
    const attempts = tagged.map((entry, idx) => ({ ...entry.attempt, attempt: idx + 1 }));
    const tags = [];
    for (const s of sourceProblems) {
        for (const t of s.tags) {
            if (!tags.includes(t))
                tags.push(t);
        }
    }
    for (const t of cleanList(input.tags)) {
        if (!tags.includes(t))
            tags.push(t);
    }
    const aka = [];
    const seenNames = new Set([titleKey]);
    for (const s of sourceProblems) {
        for (const n of [s.name, ...(s.aka ?? [])]) {
            const key = normalizeName(n);
            if (key && !seenNames.has(key)) {
                seenNames.add(key);
                aka.push(n);
            }
        }
    }
    const openedCandidates = sourceProblems.map((s) => s.opened_at).filter(Boolean).sort();
    const openedAt = openedCandidates[0] ?? ts;
    const newId = `P${ledger.next_id}`;
    ledger.next_id += 1;
    const created = {
        id: newId,
        name: title,
        archived: false,
        tags,
        opened_at: openedAt,
        updated_at: ts,
        attempts,
        supersedes: sourceIds,
        ...(aka.length > 0 ? { aka } : {}),
    };
    for (const s of sourceProblems) {
        s.archived = true;
        s.superseded_by = newId;
    }
    ledger.problems.push(created);
    return created;
}
function attemptText(a) {
    const parts = [
        a.what ?? "",
        a.predicted ?? "",
        a.observed ?? "",
        a.verdict ?? "",
        a.harness ?? "",
        a.model ?? "",
        ...(a.files ?? []),
        ...(a.evidence ?? []),
    ];
    return parts.join(" ").toLowerCase();
}
function problemText(p) {
    const parts = [
        p.id,
        p.name,
        p.archived ? "archived" : "",
        p.superseded_by ?? "",
        ...(p.supersedes ?? []),
        ...(p.aka ?? []),
        ...p.tags,
    ];
    return parts.join(" ").toLowerCase();
}
export function find(ledger, query = "", options = {}) {
    const tokens = (query || "")
        .split(/\s+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
    const wantTags = new Set(cleanList(options.tags).map((t) => t.toLowerCase()));
    const wantVerdicts = new Set(cleanList(options.verdicts));
    const badVerdicts = Array.from(wantVerdicts).filter((v) => !isVerdict(v));
    if (badVerdicts.length > 0) {
        throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}; got ${badVerdicts.sort().join(", ")}`);
    }
    const results = [];
    const sortedProblems = [...ledger.problems].sort((a, b) => idNum(a.id) - idNum(b.id));
    for (const p of sortedProblems) {
        if (p.archived && !options.includeArchived) {
            continue;
        }
        if (wantTags.size > 0) {
            const pTags = new Set(p.tags.map((t) => t.toLowerCase()));
            let allMatch = true;
            for (const wt of wantTags) {
                if (!pTags.has(wt)) {
                    allMatch = false;
                    break;
                }
            }
            if (!allMatch)
                continue;
        }
        let attempts = p.attempts;
        if (wantVerdicts.size > 0) {
            attempts = attempts.filter((a) => wantVerdicts.has(a.verdict));
            if (attempts.length === 0)
                continue;
        }
        const ptext = problemText(p);
        const atexts = attempts.map(attemptText);
        const haystack = ptext + " " + atexts.join(" ");
        if (!tokens.every((t) => haystack.includes(t))) {
            continue;
        }
        const matched = tokens.length > 0 ? attempts.filter((_, idx) => tokens.some((t) => atexts[idx].includes(t))) : [...attempts];
        results.push({ problem: p, attempts: matched });
    }
    return results;
}
