import * as fs from "node:fs";
import * as path from "node:path";
import { SIM_DIR, VCS_MODES } from "../config.js";
import { SimError } from "../core/errors.js";
import { atomicWrite, readOptional, realpathSafe } from "../core/fs.js";
import { detectGitWorktree, resolveGitDirFromDotGit, runGit } from "../core/git.js";
import { normalizeSlashes } from "../core/utils.js";
export const EXCLUDE_LINE = ".sim/";
export const EXCLUDE_COMMENT = "# sim-harness: keep SIM ledger local (vcs_mode=local)";
export const TRANSIENT_EXCLUDE_COMMENT = "# sim-harness: exclude transient SIM runtime state";
export const TRANSIENT_EXCLUDE_LINES = [
    ".sim/queue.json",
    ".sim/proposals.json",
    ".sim/.lock",
    ".sim/usage.jsonl",
    ".sim/worktrees/",
    ".sim/skill-drafts/",
];
export function gitExcludePath(root, options = {}) {
    const useGit = options.useGitBinary ?? true;
    if (useGit) {
        const res = runGit(root, ["rev-parse", "--git-path", "info/exclude"], undefined, { timeout: 10_000 });
        if (res.ok && res.stdout) {
            return path.isAbsolute(res.stdout) ? res.stdout : path.normalize(path.join(root, res.stdout));
        }
        if (!res.missingGit) {
            return null;
        }
    }
    let cur = path.resolve(root);
    while (true) {
        const dotGit = path.join(cur, ".git");
        try {
            const resolved = resolveGitDirFromDotGit(cur);
            if (resolved) {
                return path.join(resolved.commonDir ?? resolved.gitDir, "info", "exclude");
            }
            if (fs.existsSync(dotGit)) {
                return null;
            }
        }
        catch {
            // not here
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            return null;
        }
        cur = parent;
    }
}
function projectRelPrefix(root, options = {}) {
    const useGit = options.useGitBinary ?? true;
    if (useGit) {
        const topRes = runGit(root, ["rev-parse", "--show-toplevel"], undefined, { timeout: 10_000 });
        if (topRes.ok && topRes.stdout) {
            const rel = path.relative(realpathSafe(topRes.stdout), realpathSafe(root));
            if (rel && rel !== "." && !rel.startsWith("..")) {
                return `${normalizeSlashes(rel)}/`;
            }
            return "";
        }
        if (!topRes.missingGit) {
            return "";
        }
    }
    const wt = detectGitWorktree(root);
    if (wt) {
        const rel = path.relative(realpathSafe(wt.worktreeTop), realpathSafe(root));
        if (rel && rel !== "." && !rel.startsWith("..")) {
            return `${normalizeSlashes(rel)}/`;
        }
    }
    return "";
}
function matchesSimDirExclude(trimmedLine, prefix) {
    if ([".sim/", ".sim", "/.sim/", "/.sim"].includes(trimmedLine)) {
        return prefix === "" || !trimmedLine.startsWith("/");
    }
    if (prefix) {
        return [`${prefix}.sim/`, `${prefix}.sim`, `/${prefix}.sim/`, `/${prefix}.sim`].includes(trimmedLine);
    }
    return false;
}
function stripManagedBlock(lines, comment, expectedLines, baseLines) {
    const expectedSet = new Set(expectedLines);
    const out = [];
    let i = 0;
    let removed = false;
    while (i < lines.length) {
        if (lines[i].trim() === comment) {
            let j = i + 1;
            while (j < lines.length && expectedSet.has(lines[j].trim())) {
                j += 1;
            }
            if (j === i + 1 &&
                i + 1 < lines.length &&
                baseLines.some((base) => {
                    const nextTrim = lines[i + 1].trim();
                    return nextTrim === base || nextTrim.endsWith(`/${base}`);
                })) {
                out.push(lines[i]);
                i += 1;
                continue;
            }
            removed = true;
            i = j;
            continue;
        }
        out.push(lines[i]);
        i += 1;
    }
    return { lines: out, removed };
}
export function configureVcs(root, mode, options = {}) {
    if (!VCS_MODES.includes(mode)) {
        throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
    }
    const msgs = [];
    const excludePath = gitExcludePath(root, options);
    if (excludePath === null) {
        if (mode === "local") {
            msgs.push("warning: not inside a git repository; vcs_mode=local has nothing to exclude");
        }
        return msgs;
    }
    const current = readOptional(excludePath) ?? "";
    const lines = current ? current.split(/\r?\n/) : [];
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    const prefix = projectRelPrefix(root, options);
    const localExcludeLine = `${prefix}${EXCLUDE_LINE}`;
    const transientLines = TRANSIENT_EXCLUDE_LINES.map((ln) => `${prefix}${ln}`);
    const relExclude = path.relative(root, excludePath) || excludePath;
    if (mode === "local") {
        const stripped = stripManagedBlock(lines, TRANSIENT_EXCLUDE_COMMENT, transientLines, TRANSIENT_EXCLUDE_LINES);
        const hasEntry = stripped.lines.some((ln) => matchesSimDirExclude(ln.trim(), prefix));
        if (hasEntry && !stripped.removed) {
            return msgs;
        }
        const nextLines = hasEntry ? stripped.lines : [...stripped.lines, EXCLUDE_COMMENT, localExcludeLine];
        atomicWrite(excludePath, nextLines.length > 0 ? nextLines.join("\n") + "\n" : "");
        if (!hasEntry) {
            msgs.push(`added ${localExcludeLine} to ${relExclude}`);
            if (options.useGitBinary ?? true) {
                const tracked = runGit(root, ["ls-files", "--", SIM_DIR], undefined, { timeout: 10_000 });
                if (tracked.ok && tracked.stdout) {
                    const rmTarget = localExcludeLine.replace(/\/+$/, "");
                    msgs.push(`warning: .sim/ is already tracked by git; run \`git rm -r --cached ${rmTarget}\` to stop tracking it`);
                }
            }
        }
        else if (stripped.removed) {
            msgs.push(`removed transient SIM entries from ${relExclude}`);
        }
        return msgs;
    }
    // tracked: remove only the local-mode block sim-harness added, and ensure transient runtime state is excluded
    const strippedLocal = stripManagedBlock(lines, EXCLUDE_COMMENT, [localExcludeLine], [EXCLUDE_LINE]);
    const hasUserSimDirEntry = strippedLocal.lines.some((ln) => matchesSimDirExclude(ln.trim(), prefix));
    if (hasUserSimDirEntry) {
        if (strippedLocal.removed) {
            atomicWrite(excludePath, strippedLocal.lines.length > 0 ? strippedLocal.lines.join("\n") + "\n" : "");
            msgs.push(`removed sim-harness ${localExcludeLine} entry from ${relExclude}`);
        }
        msgs.push(`warning: ${relExclude} excludes ${localExcludeLine} (not added by sim-harness); left untouched`);
        return msgs;
    }
    const existingSet = new Set(strippedLocal.lines.map((ln) => ln.trim()));
    const missingTransient = transientLines.filter((entry) => !existingSet.has(entry) && !existingSet.has(`/${entry}`));
    if (!strippedLocal.removed && missingTransient.length === 0) {
        return msgs;
    }
    let nextLines = strippedLocal.lines;
    let addedTransient = [];
    if (missingTransient.length > 0) {
        const strippedTransient = stripManagedBlock(strippedLocal.lines, TRANSIENT_EXCLUDE_COMMENT, transientLines, TRANSIENT_EXCLUDE_LINES);
        nextLines = strippedTransient.lines;
        const nextSet = new Set(nextLines.map((ln) => ln.trim()));
        addedTransient = transientLines.filter((entry) => !nextSet.has(entry) && !nextSet.has(`/${entry}`));
        if (addedTransient.length > 0) {
            nextLines = [...nextLines, TRANSIENT_EXCLUDE_COMMENT, ...addedTransient];
        }
    }
    atomicWrite(excludePath, nextLines.length > 0 ? nextLines.join("\n") + "\n" : "");
    if (strippedLocal.removed) {
        msgs.push(`removed sim-harness ${localExcludeLine} entry from ${relExclude}`);
    }
    if (addedTransient.length > 0) {
        msgs.push(`excluded transient SIM state (${addedTransient.join(", ")}) in ${relExclude}`);
    }
    return msgs;
}
