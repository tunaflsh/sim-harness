import * as path from "node:path";
import { SIM_DIR, VCS_MODES } from "../config/constants.js";
import { SimError } from "../core/errors.js";
import { atomicWrite, readOptional } from "../core/fs.js";
import { resolveGitDirFromDotGit, runGit } from "../core/git.js";
export const EXCLUDE_LINE = ".sim/";
export const EXCLUDE_COMMENT = "# sim-harness: keep SIM ledger local (vcs_mode=local)";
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
        try {
            const resolved = resolveGitDirFromDotGit(cur);
            if (resolved) {
                return path.join(resolved.commonDir ?? resolved.gitDir, "info", "exclude");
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
    const hasEntry = lines.some((ln) => [".sim/", ".sim", "/.sim/", "/.sim"].includes(ln.trim()));
    if (mode === "local") {
        if (hasEntry) {
            return msgs;
        }
        let next = current;
        if (next && !next.endsWith("\n")) {
            next += "\n";
        }
        next += `${EXCLUDE_COMMENT}\n${EXCLUDE_LINE}\n`;
        atomicWrite(excludePath, next);
        msgs.push(`added ${EXCLUDE_LINE} to ${path.relative(root, excludePath)}`);
        const tracked = runGit(root, ["ls-files", "--", SIM_DIR], undefined, { timeout: 10_000 });
        if (tracked.ok && tracked.stdout) {
            msgs.push("warning: .sim/ is already tracked by git; run `git rm -r --cached .sim` to stop tracking it");
        }
        return msgs;
    }
    // tracked: remove only the block sim-harness added
    const out = [];
    let i = 0;
    let changed = false;
    while (i < lines.length) {
        if (lines[i].trim() === EXCLUDE_COMMENT) {
            changed = true;
            if (i + 1 < lines.length && lines[i + 1].trim() === EXCLUDE_LINE) {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        out.push(lines[i]);
        i += 1;
    }
    if (changed) {
        atomicWrite(excludePath, out.length > 0 ? out.join("\n") + "\n" : "");
        msgs.push(`removed sim-harness ${EXCLUDE_LINE} entry from ${path.relative(root, excludePath)}`);
    }
    else if (hasEntry) {
        msgs.push(`warning: ${path.relative(root, excludePath)} excludes .sim/ (not added by sim-harness); left untouched`);
    }
    return msgs;
}
