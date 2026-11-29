#!/usr/bin/env node
export declare const SIM_TOOL_NAME = "sim";
export declare const SIM_ACTIONS: readonly ["init", "summary", "log", "show", "find", "archive", "unarchive", "merge", "import", "check_tools", "install_git_hook", "sync"];
export type SimAction = (typeof SIM_ACTIONS)[number];
export declare const SIM_TOOL_DESCRIPTION: string;
export declare const SIM_TOOL_INPUT_SCHEMA: {
    readonly type: "object";
    readonly properties: {
        readonly action: {
            readonly type: "string";
            readonly enum: readonly ["init", "summary", "log", "show", "find", "archive", "unarchive", "merge", "import", "check_tools", "install_git_hook", "sync"];
            readonly description: "Operation to perform.";
        };
        readonly cwd: {
            readonly type: "string";
            readonly description: "Workspace/project directory (defaults to process.cwd()).";
        };
        readonly id: {
            readonly type: "string";
            readonly description: "Problem ID (P#, follows aliases) for log/show/archive/unarchive.";
        };
        readonly name: {
            readonly type: "string";
            readonly description: "Problem title for log (reuses normalized match or creates P#).";
        };
        readonly what: {
            readonly type: "string";
            readonly description: "What was tried and why (required for log).";
        };
        readonly observed: {
            readonly type: "string";
            readonly description: "Observed outcome (required for log).";
        };
        readonly verdict: {
            readonly type: "string";
            readonly enum: readonly ["falsified", "partial", "fixed", "regressed"];
            readonly description: "Evaluated outcome for log (or single-verdict filter for find).";
        };
        readonly predicted: {
            readonly type: "string";
            readonly description: "Optional predicted outcome for log.";
        };
        readonly reverted: {
            readonly type: "boolean";
            readonly description: "Whether changes were reverted (log default: true for falsified, false otherwise).";
        };
        readonly reopen: {
            readonly type: "boolean";
            readonly description: "Unarchive an archived problem when logging against it.";
        };
        readonly files: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Modified/inspected files (log).";
        };
        readonly evidence: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Paths to logs/diffs/captures (log).";
        };
        readonly tags: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Tags (log, summary, find).";
        };
        readonly meta: {
            readonly type: "object";
            readonly additionalProperties: {
                readonly type: "string";
            };
            readonly description: "Key/value metadata (log).";
        };
        readonly harness: {
            readonly type: "string";
            readonly description: "Optional harness audit tag (log).";
        };
        readonly model: {
            readonly type: "string";
            readonly description: "Optional model audit tag (log).";
        };
        readonly focus: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Problem IDs to expand first (summary).";
        };
        readonly budget: {
            readonly type: "integer";
            readonly description: "Soft char budget override (summary).";
        };
        readonly query: {
            readonly type: "string";
            readonly description: "Search query terms (find).";
        };
        readonly verdicts: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
                readonly enum: readonly ["falsified", "partial", "fixed", "regressed"];
            };
            readonly description: "Filter verdicts (find).";
        };
        readonly include_archived: {
            readonly type: "boolean";
            readonly description: "Include archived problems (find).";
        };
        readonly json: {
            readonly type: "boolean";
            readonly description: "Return JSON output (show, find, import, check_tools).";
        };
        readonly src: {
            readonly type: "string";
            readonly description: "Source problem ID to merge from (merge).";
        };
        readonly dst: {
            readonly type: "string";
            readonly description: "Destination problem ID to merge into (merge).";
        };
        readonly batch: {
            readonly type: "object";
            readonly properties: {
                readonly problems: {
                    readonly type: "array";
                    readonly items: {
                        readonly type: "object";
                    };
                };
            };
            readonly description: "Inline JSON batch ({ problems: [...] }) for import.";
        };
        readonly batch_path: {
            readonly type: "string";
            readonly description: "Path to batch JSON file for import.";
        };
        readonly dry_run: {
            readonly type: "boolean";
            readonly description: "Validate import without modifying disk.";
        };
        readonly archive_resolved: {
            readonly type: "boolean";
            readonly description: "Archive imported problems whose latest verdict is fixed.";
        };
        readonly staged: {
            readonly type: "boolean";
            readonly description: "Inspect only staged tools_dir files (check_tools).";
        };
        readonly strict: {
            readonly type: "boolean";
            readonly description: "Fail on undocumented tools even in warn/off mode (check_tools).";
        };
        readonly no_sync: {
            readonly type: "boolean";
            readonly description: "Skip auto-sync (check_tools).";
        };
        readonly project_name: {
            readonly type: "string";
            readonly description: "Project name (init).";
        };
        readonly meta_fields: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Configured meta keys (init).";
        };
        readonly tools_dir: {
            readonly type: "string";
            readonly description: "Tools directory; '' disables tool gate (init).";
        };
        readonly skills_dir: {
            readonly type: "string";
            readonly description: "Skills directory (init).";
        };
        readonly tool_gate_mode: {
            readonly type: "string";
            readonly enum: readonly ["enforce", "warn", "off"];
            readonly description: "Tool gate mode (init).";
        };
        readonly summary_budget_chars: {
            readonly type: "integer";
            readonly description: "Summary soft budget in chars (init, default 16000).";
        };
        readonly push_max_chars: {
            readonly type: "integer";
            readonly description: "Synced block hard cap (init, default 0 = static pointer).";
        };
        readonly auto_sync: {
            readonly type: "boolean";
            readonly description: "Auto-sync instruction files on writes (init).";
        };
        readonly vcs_mode: {
            readonly type: "string";
            readonly enum: readonly ["tracked", "local"];
            readonly description: "VCS mode: tracked | local (init).";
        };
        readonly sync_targets: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "Sync targets as 'path[:mode]' strings (e.g. 'AGENTS.md:fenced') (init).";
        };
        readonly force: {
            readonly type: "boolean";
            readonly description: "Reset config to defaults (+provided options); ledger kept (init).";
        };
    };
    readonly required: readonly ["action"];
};
export declare const SIM_TOOL_DEFINITION: {
    name: string;
    description: string;
    inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly action: {
                readonly type: "string";
                readonly enum: readonly ["init", "summary", "log", "show", "find", "archive", "unarchive", "merge", "import", "check_tools", "install_git_hook", "sync"];
                readonly description: "Operation to perform.";
            };
            readonly cwd: {
                readonly type: "string";
                readonly description: "Workspace/project directory (defaults to process.cwd()).";
            };
            readonly id: {
                readonly type: "string";
                readonly description: "Problem ID (P#, follows aliases) for log/show/archive/unarchive.";
            };
            readonly name: {
                readonly type: "string";
                readonly description: "Problem title for log (reuses normalized match or creates P#).";
            };
            readonly what: {
                readonly type: "string";
                readonly description: "What was tried and why (required for log).";
            };
            readonly observed: {
                readonly type: "string";
                readonly description: "Observed outcome (required for log).";
            };
            readonly verdict: {
                readonly type: "string";
                readonly enum: readonly ["falsified", "partial", "fixed", "regressed"];
                readonly description: "Evaluated outcome for log (or single-verdict filter for find).";
            };
            readonly predicted: {
                readonly type: "string";
                readonly description: "Optional predicted outcome for log.";
            };
            readonly reverted: {
                readonly type: "boolean";
                readonly description: "Whether changes were reverted (log default: true for falsified, false otherwise).";
            };
            readonly reopen: {
                readonly type: "boolean";
                readonly description: "Unarchive an archived problem when logging against it.";
            };
            readonly files: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Modified/inspected files (log).";
            };
            readonly evidence: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Paths to logs/diffs/captures (log).";
            };
            readonly tags: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Tags (log, summary, find).";
            };
            readonly meta: {
                readonly type: "object";
                readonly additionalProperties: {
                    readonly type: "string";
                };
                readonly description: "Key/value metadata (log).";
            };
            readonly harness: {
                readonly type: "string";
                readonly description: "Optional harness audit tag (log).";
            };
            readonly model: {
                readonly type: "string";
                readonly description: "Optional model audit tag (log).";
            };
            readonly focus: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Problem IDs to expand first (summary).";
            };
            readonly budget: {
                readonly type: "integer";
                readonly description: "Soft char budget override (summary).";
            };
            readonly query: {
                readonly type: "string";
                readonly description: "Search query terms (find).";
            };
            readonly verdicts: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                    readonly enum: readonly ["falsified", "partial", "fixed", "regressed"];
                };
                readonly description: "Filter verdicts (find).";
            };
            readonly include_archived: {
                readonly type: "boolean";
                readonly description: "Include archived problems (find).";
            };
            readonly json: {
                readonly type: "boolean";
                readonly description: "Return JSON output (show, find, import, check_tools).";
            };
            readonly src: {
                readonly type: "string";
                readonly description: "Source problem ID to merge from (merge).";
            };
            readonly dst: {
                readonly type: "string";
                readonly description: "Destination problem ID to merge into (merge).";
            };
            readonly batch: {
                readonly type: "object";
                readonly properties: {
                    readonly problems: {
                        readonly type: "array";
                        readonly items: {
                            readonly type: "object";
                        };
                    };
                };
                readonly description: "Inline JSON batch ({ problems: [...] }) for import.";
            };
            readonly batch_path: {
                readonly type: "string";
                readonly description: "Path to batch JSON file for import.";
            };
            readonly dry_run: {
                readonly type: "boolean";
                readonly description: "Validate import without modifying disk.";
            };
            readonly archive_resolved: {
                readonly type: "boolean";
                readonly description: "Archive imported problems whose latest verdict is fixed.";
            };
            readonly staged: {
                readonly type: "boolean";
                readonly description: "Inspect only staged tools_dir files (check_tools).";
            };
            readonly strict: {
                readonly type: "boolean";
                readonly description: "Fail on undocumented tools even in warn/off mode (check_tools).";
            };
            readonly no_sync: {
                readonly type: "boolean";
                readonly description: "Skip auto-sync (check_tools).";
            };
            readonly project_name: {
                readonly type: "string";
                readonly description: "Project name (init).";
            };
            readonly meta_fields: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Configured meta keys (init).";
            };
            readonly tools_dir: {
                readonly type: "string";
                readonly description: "Tools directory; '' disables tool gate (init).";
            };
            readonly skills_dir: {
                readonly type: "string";
                readonly description: "Skills directory (init).";
            };
            readonly tool_gate_mode: {
                readonly type: "string";
                readonly enum: readonly ["enforce", "warn", "off"];
                readonly description: "Tool gate mode (init).";
            };
            readonly summary_budget_chars: {
                readonly type: "integer";
                readonly description: "Summary soft budget in chars (init, default 16000).";
            };
            readonly push_max_chars: {
                readonly type: "integer";
                readonly description: "Synced block hard cap (init, default 0 = static pointer).";
            };
            readonly auto_sync: {
                readonly type: "boolean";
                readonly description: "Auto-sync instruction files on writes (init).";
            };
            readonly vcs_mode: {
                readonly type: "string";
                readonly enum: readonly ["tracked", "local"];
                readonly description: "VCS mode: tracked | local (init).";
            };
            readonly sync_targets: {
                readonly type: "array";
                readonly items: {
                    readonly type: "string";
                };
                readonly description: "Sync targets as 'path[:mode]' strings (e.g. 'AGENTS.md:fenced') (init).";
            };
            readonly force: {
                readonly type: "boolean";
                readonly description: "Reset config to defaults (+provided options); ledger kept (init).";
            };
        };
        readonly required: readonly ["action"];
    };
};
export interface SimToolResult {
    text: string;
    isError?: boolean;
}
export declare function executeSimTool(rawArgs: unknown, options?: {
    env?: NodeJS.ProcessEnv;
    defaultCwd?: string;
}): Promise<SimToolResult>;
export interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: unknown;
    error?: {
        code: number;
        message: string;
    };
}
export declare function handleJsonRpcMessage(msg: unknown): Promise<JsonRpcResponse | null>;
export declare function startStdioServer(input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): void;
