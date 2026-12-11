import * as fs from "node:fs";
import * as path from "node:path";
import { defaultConfig, isInitialized, loadConfig, validateConfig, withProjectLock, writeConfig, } from "../config.js";
import { SimError, SyncError } from "../core/errors.js";
import { detectGitWorktree } from "../core/git.js";
import { ledgerPath, loadLedger, newLedger, saveLedger } from "../ledger/store.js";
import { contextWarnings, syncAll } from "../sync/fenced-sync.js";
import { installGitHook } from "../sync/hook.js";
import { configureVcs } from "../sync/vcs.js";
import { checkTools } from "../tool-gate/drafts.js";
export function applyInitPatch(base, patch = {}) {
    const cfg = {
        ...base,
        tools_ignore: [...base.tools_ignore],
        sync_targets: [...base.sync_targets],
    };
    if (patch.toolsDir !== undefined)
        cfg.tools_dir = patch.toolsDir;
    if (patch.skillsDir !== undefined)
        cfg.skills_dir = patch.skillsDir;
    if (patch.toolGateMode !== undefined)
        cfg.tool_gate_mode = patch.toolGateMode;
    if (patch.toolsIgnore !== undefined)
        cfg.tools_ignore = [...patch.toolsIgnore];
    if (patch.summaryBudgetChars !== undefined)
        cfg.summary_budget_chars = patch.summaryBudgetChars;
    if (patch.vcsMode !== undefined)
        cfg.vcs_mode = patch.vcsMode;
    if (patch.syncTargets !== undefined)
        cfg.sync_targets = [...patch.syncTargets];
    if (patch.queueRule !== undefined)
        cfg.queue_rule = patch.queueRule;
    if (patch.toolRule !== undefined) {
        if (patch.toolRule.trim()) {
            cfg.tool_rule = patch.toolRule;
        }
        else {
            delete cfg.tool_rule;
        }
    }
    if (patch.proposeDir !== undefined) {
        if (patch.proposeDir.trim()) {
            cfg.propose_dir = patch.proposeDir;
        }
        else {
            delete cfg.propose_dir;
        }
    }
    return cfg;
}
export async function executeInit(options) {
    const { root } = options;
    if (options.createDir) {
        fs.mkdirSync(root, { recursive: true });
    }
    else if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        throw new SimError(`${root} is not a directory`);
    }
    const label = options.worktreeLabel ?? "'init'";
    const wt = detectGitWorktree(root);
    if (wt?.isLinked) {
        throw new SimError(`cannot run ${label} inside a linked git worktree (${wt.worktreeTop}); run ${label} in the primary worktree (${wt.primaryTop})`);
    }
    const force = Boolean(options.force);
    const patch = options.patch ?? {};
    let prepared = null;
    if (options.prepareConfig) {
        options.beforePrepare?.();
        const existing = isInitialized(root) && !force;
        const base = existing ? loadConfig(root) : defaultConfig();
        const transformed = await options.prepareConfig(applyInitPatch(base, patch), existing);
        prepared = { config: validateConfig(transformed), existing };
    }
    else if (options.preValidate) {
        const previewExisting = isInitialized(root) && !force;
        const previewBase = previewExisting ? loadConfig(root) : defaultConfig();
        validateConfig(applyInitPatch(previewBase, patch));
    }
    return withProjectLock(root, () => {
        const existing = prepared !== null ? prepared.existing : isInitialized(root) && !force;
        const cfg = prepared !== null
            ? prepared.config
            : validateConfig(applyInitPatch(existing ? loadConfig(root) : defaultConfig(), patch));
        const lpath = ledgerPath(root);
        const ledgerCreated = !fs.existsSync(lpath);
        if (!ledgerCreated && options.validateExistingLedger) {
            loadLedger(root);
        }
        const savedCfg = writeConfig(root, cfg);
        if (ledgerCreated) {
            saveLedger(root, newLedger());
        }
        const vcsMessages = configureVcs(root, savedCfg.vcs_mode);
        let syncResults;
        let syncFailed = false;
        let syncError;
        try {
            syncResults = syncAll(root, savedCfg);
        }
        catch (err) {
            if (err instanceof SyncError && err.results) {
                syncResults = err.results;
                syncFailed = true;
                syncError = err.message;
            }
            else {
                throw err;
            }
        }
        let hookNote = null;
        if (options.installGitHook) {
            const hookRes = installGitHook(root);
            hookNote = `pre-commit hook: ${path.relative(root, hookRes.path) || hookRes.path} (${hookRes.status})`;
        }
        const warnings = contextWarnings(root, savedCfg);
        const toolReport = checkTools(root, savedCfg);
        if (toolReport.enabled && !toolReport.ok) {
            warnings.push(toolReport.failureMessage());
        }
        return {
            root,
            existing,
            ledgerCreated,
            vcsMessages,
            syncResults,
            syncFailed,
            ...(syncError !== undefined ? { syncError } : {}),
            hookNote,
            warnings,
        };
    });
}
