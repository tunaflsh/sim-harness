import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli.js";
import { findProjectRoot, SimError } from "./config.js";
import { executeSimTool, SIM_TOOL_DESCRIPTION, SIM_TOOL_INPUT_SCHEMA, SIM_TOOL_NAME, } from "./mcp.js";
export * from "./config.js";
export * from "./ledger.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli } from "./cli.js";
export { executeSimTool, handleJsonRpcMessage, SIM_ACTIONS, SIM_TOOL_DEFINITION, SIM_TOOL_DESCRIPTION, SIM_TOOL_INPUT_SCHEMA, SIM_TOOL_NAME, startStdioServer, } from "./mcp.js";
/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export const name = "sim-harness";
export const inject = {
    optional: ["skills", "tools", "commands", "mcp"],
};
export function packageRoot() {
    let cur = path.dirname(fileURLToPath(import.meta.url));
    while (true) {
        if (fs.existsSync(path.join(cur, "package.json"))) {
            return cur;
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
        }
        cur = parent;
    }
}
export function skillsRoot() {
    return path.join(packageRoot(), "skills");
}
export function mcpServerPath() {
    return path.join(packageRoot(), "dist", "mcp.js");
}
export function mcpServerConfig() {
    return {
        serverName: "sim-harness",
        transport: "stdio",
        command: "node",
        args: [mcpServerPath()],
    };
}
/**
 * Shell-like argument tokenizer supporting single/double quotes and backslash
 * escapes for interactive `/sim <args>` slash commands.
 */
export function tokenizeArgs(input) {
    const args = [];
    let cur = "";
    let hasToken = false;
    let quote = null;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (quote === "'") {
            if (ch === "'") {
                quote = null;
            }
            else {
                cur += ch;
            }
            continue;
        }
        if (quote === '"') {
            if (ch === "\\") {
                if (i + 1 < input.length) {
                    const next = input[i + 1];
                    if (next === '"' || next === "\\" || next === "$" || next === "`") {
                        cur += next;
                        i += 1;
                        continue;
                    }
                }
                cur += ch;
            }
            else if (ch === '"') {
                quote = null;
            }
            else {
                cur += ch;
            }
            continue;
        }
        if (/\s/.test(ch)) {
            if (hasToken) {
                args.push(cur);
                cur = "";
                hasToken = false;
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            hasToken = true;
            continue;
        }
        if (ch === "\\" && i + 1 < input.length) {
            cur += input[i + 1];
            hasToken = true;
            i += 1;
            continue;
        }
        cur += ch;
        hasToken = true;
    }
    if (quote !== null) {
        throw new SimError(`unterminated ${quote} quote in command arguments`);
    }
    if (hasToken) {
        args.push(cur);
    }
    return args;
}
function getService(ctx, key) {
    if (!ctx)
        return undefined;
    if (ctx[key] !== undefined)
        return ctx[key];
    if (typeof ctx.get === "function") {
        return ctx.get(key);
    }
    return undefined;
}
function buildDshToolParameters() {
    const params = {};
    const requiredSet = new Set(SIM_TOOL_INPUT_SCHEMA.required);
    for (const [key, prop] of Object.entries(SIM_TOOL_INPUT_SCHEMA.properties)) {
        const p = prop;
        params[key] = {
            type: p.type,
            ...(requiredSet.has(key) ? { required: true } : {}),
            ...(p.description ? { description: p.description } : {}),
            ...(p.enum ? { enum: p.enum } : {}),
            ...(p.items ? { items: p.items } : {}),
            ...(p.properties ? { properties: p.properties } : {}),
            ...(p.additionalProperties !== undefined ? { additionalProperties: p.additionalProperties } : {}),
        };
    }
    return params;
}
export function createDshSimTool() {
    return {
        name: SIM_TOOL_NAME,
        description: SIM_TOOL_DESCRIPTION,
        inputSchema: SIM_TOOL_INPUT_SCHEMA,
        parameters: buildDshToolParameters(),
        output: {
            schema: { type: "string" },
            render: (_args, value) => [{ type: "text", text: String(value ?? "") }],
        },
        async execute(args, exec) {
            if (exec?.signal?.aborted) {
                throw new SimError("sim tool call aborted");
            }
            const defaultCwd = exec?.cwd ?? exec?.agent?.cwd;
            const merged = args && typeof args === "object" && !Array.isArray(args) && args.cwd === undefined && defaultCwd
                ? { ...args, cwd: defaultCwd }
                : args;
            const result = await executeSimTool(merged, { defaultCwd });
            if (result.isError) {
                throw new SimError(result.text);
            }
            return result.text;
        },
    };
}
export function createDshSimCommand() {
    return {
        name: "sim",
        description: "Run SIM ledger and tool-skill gate commands (summary, log, show, find, archive, check-tools, init, sync)",
        input: {
            hint: "<summary|log|show|find|archive|unarchive|merge|import|check-tools|install-git-hook|sync|init> [args...]",
            attachments: false,
        },
        recordInput: true,
        async handler(ctxOrArgv, session) {
            let argv;
            let cwd;
            try {
                if (Array.isArray(ctxOrArgv)) {
                    argv = [...ctxOrArgv];
                    cwd = session?.cwd ?? process.cwd();
                }
                else {
                    ctxOrArgv?.signal?.throwIfAborted?.();
                    cwd = ctxOrArgv?.cwd ?? ctxOrArgv?.agent?.cwd ?? session?.cwd ?? process.cwd();
                    if (Array.isArray(ctxOrArgv?.args)) {
                        argv = [...ctxOrArgv.args];
                    }
                    else {
                        argv = tokenizeArgs(ctxOrArgv?.rawInput ?? "");
                    }
                }
            }
            catch (err) {
                return { kind: "error", text: `sim: ${err instanceof Error ? err.message : String(err)}` };
            }
            if (argv.length === 0) {
                argv = findProjectRoot(cwd) !== null ? ["summary"] : ["--help"];
            }
            else if (argv[0] === "help") {
                argv = ["--help"];
            }
            let stdout = "";
            let stderr = "";
            try {
                const code = await runCli(argv, {
                    stdout: (text) => {
                        stdout += text;
                    },
                    stderr: (text) => {
                        stderr += text;
                    },
                    isTTY: false,
                    readStdin: () => {
                        throw new SimError("stdin ('-') is not supported in interactive /sim command; pass a file path instead");
                    },
                    cwd,
                    env: process.env,
                });
                const combined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
                return {
                    kind: code === 0 ? "success" : "error",
                    text: combined,
                };
            }
            catch (err) {
                return {
                    kind: "error",
                    text: `sim: ${err instanceof Error ? err.message : String(err)}`,
                };
            }
        },
    };
}
export function apply(ctx) {
    if (!ctx)
        return;
    const skills = getService(ctx, "skills");
    if (skills) {
        const dir = skillsRoot();
        if (typeof skills.addDir === "function") {
            skills.addDir(dir);
        }
        else if (typeof skills.addDirectory === "function") {
            skills.addDirectory(dir);
        }
        else if (typeof skills.register === "function") {
            skills.register({ name: "sim", path: path.join(dir, "sim", "SKILL.md") });
        }
    }
    const tools = getService(ctx, "tools");
    let registeredTool = false;
    if (tools && typeof tools.register === "function") {
        try {
            tools.register(createDshSimTool());
            registeredTool = true;
        }
        catch {
            // Fall through to ctx.mcp if the host requires a host-branded tool descriptor.
            registeredTool = false;
        }
    }
    if (!registeredTool) {
        const mcp = getService(ctx, "mcp");
        if (mcp) {
            if (typeof mcp.register === "function") {
                mcp.register(mcpServerConfig());
            }
            else if (typeof mcp.addServer === "function") {
                mcp.addServer(mcpServerConfig());
            }
        }
    }
    const commands = getService(ctx, "commands");
    if (commands && typeof commands.register === "function") {
        commands.register(createDshSimCommand());
    }
}
