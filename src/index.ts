import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { SimError } from "./config.js";
import {
  executeSimTool,
  SIM_TOOL_DESCRIPTION,
  SIM_TOOL_INPUT_SCHEMA,
  SIM_TOOL_NAME,
} from "./mcp.js";
import { parseFrontmatter } from "./tool-gate.js";

export * from "./config.js";
export * from "./ledger.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli, type CliIO } from "./cli.js";
export {
  executeSimTool,
  handleJsonRpcMessage,
  SIM_ACTIONS,
  SIM_TOOL_DEFINITION,
  SIM_TOOL_DESCRIPTION,
  SIM_TOOL_INPUT_SCHEMA,
  SIM_TOOL_NAME,
  startStdioServer,
  type JsonRpcResponse,
  type SimAction,
  type SimToolResult,
} from "./mcp.js";

/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export const name = "sim-harness";

export const inject = ["skills", "tools"] as const;

export const BUNDLED_SKILL_RANK = 600;

export function packageRoot(): string {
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

export function skillsRoot(): string {
  return path.join(packageRoot(), "skills");
}

export function mcpServerPath(): string {
  return path.join(packageRoot(), "dist", "mcp.js");
}

export interface DshSkillInvocation {
  modelInvocable: boolean;
  userInvocable: boolean;
}

export interface DshSkillResourceBase {
  kind: "directory";
  path: string;
}

export interface DshSkillCandidate {
  name: string;
  description: string;
  invocation: DshSkillInvocation;
  provider: string;
  source: string;
  resourceBase: DshSkillResourceBase;
  path: string;
  rank: number;
  locator: string;
}

export interface DshSkillDefinition extends Omit<DshSkillCandidate, "rank" | "locator"> {
  content: string;
}

export interface DshSkillProvider {
  name: string;
  list: () => Promise<DshSkillCandidate[]>;
  get: (candidate: DshSkillCandidate) => Promise<DshSkillDefinition | undefined>;
}

export interface DshJsonSchema {
  type?: string;
  description?: string;
  enum?: readonly unknown[];
  const?: unknown;
  items?: DshJsonSchema;
  properties?: Record<string, DshJsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface DshToolExecution {
  callId?: string;
  name?: string;
  arguments?: unknown;
  agent?: { session?: unknown };
  signal?: AbortSignal;
}

export interface DshToolDefinition {
  name: string;
  description: string;
  parameters: DshJsonSchema;
  output: {
    schema: DshJsonSchema;
    render: (_args: unknown, value: unknown) => Array<{ type: "text"; text: string }>;
  };
  isConcurrencySafe: (args: unknown) => boolean;
  execute: (args: Record<string, unknown>, exec?: DshToolExecution) => Promise<string>;
}

interface DshWorkingDirectoryService {
  get?: (session: unknown) => string;
  defaultDirectory?: string;
}

export interface DshContext {
  get?: (key: string) => unknown;
  skills?: {
    registerProvider?: (factory: () => DshSkillProvider) => unknown;
  };
  tools?: {
    register?: (tool: DshToolDefinition) => unknown;
  };
}

const READ_ONLY_ACTIONS = new Set(["summary", "show", "find", "check_tools"]);

/**
 * Parse a SKILL.md file into validated frontmatter metadata and its trimmed Markdown body.
 */
function parseSkillMarkdown(raw: string): { name: string; description: string; content: string } {
  const text = raw.startsWith("\ufeff") ? raw.slice(1) : raw;
  const fm = parseFrontmatter(text);
  if (!fm || !fm.name || !fm.description) {
    throw new SimError("skills/sim/SKILL.md must declare name and description YAML frontmatter");
  }
  const lines = text.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "---" || trimmed === "...") {
      end = i;
      break;
    }
  }
  const content = (end === -1 ? text : lines.slice(end + 1).join("\n")).trim();
  return {
    name: fm.name,
    description: fm.description,
    content,
  };
}

/**
 * Create the DSH SkillProvider serving the bundled `/sim` skill from `skills/sim/SKILL.md`.
 */
export function createDshSkillProvider(): DshSkillProvider {
  const skillDir = path.join(skillsRoot(), "sim");
  const skillFile = path.join(skillDir, "SKILL.md");
  const initial = parseSkillMarkdown(fs.readFileSync(skillFile, "utf8"));
  const resourceBase: DshSkillResourceBase = {
    kind: "directory",
    path: skillDir,
  };
  const invocation: DshSkillInvocation = {
    modelInvocable: true,
    userInvocable: true,
  };
  const candidate: DshSkillCandidate = {
    name: initial.name,
    description: initial.description,
    invocation,
    provider: name,
    source: "bundled",
    resourceBase,
    path: skillFile,
    rank: BUNDLED_SKILL_RANK,
    locator: skillFile,
  };

  return {
    name,
    list: () => Promise.resolve([candidate]),
    async get(_candidate) {
      const raw = await fsPromises.readFile(skillFile, "utf8");
      const parsed = parseSkillMarkdown(raw);
      return {
        name: parsed.name,
        description: parsed.description,
        invocation,
        provider: name,
        source: "bundled",
        resourceBase,
        path: skillFile,
        content: parsed.content,
      };
    },
  };
}

function toDshSchemaProperty(prop: Record<string, unknown>): DshJsonSchema {
  const out: DshJsonSchema = {};
  if (typeof prop.type === "string") {
    out.type = prop.type;
  }
  if (typeof prop.description === "string") {
    out.description = prop.description;
  }
  if (Array.isArray(prop.enum)) {
    out.enum = [...prop.enum];
  }
  if (Object.hasOwn(prop, "const")) {
    out.const = prop.const;
  }
  if (out.type === "array" && prop.items && typeof prop.items === "object" && !Array.isArray(prop.items)) {
    out.items = toDshSchemaProperty(prop.items as Record<string, unknown>);
  }
  if (out.type === "object") {
    if (prop.properties && typeof prop.properties === "object" && !Array.isArray(prop.properties)) {
      const props: Record<string, DshJsonSchema> = {};
      for (const [k, v] of Object.entries(prop.properties as Record<string, unknown>)) {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          props[k] = toDshSchemaProperty(v as Record<string, unknown>);
        }
      }
      out.properties = props;
    }
    if (Array.isArray(prop.required)) {
      out.required = [...(prop.required as string[])];
    }
    out.additionalProperties = typeof prop.additionalProperties === "boolean" ? prop.additionalProperties : true;
  }
  return out;
}

/**
 * Convert `SIM_TOOL_INPUT_SCHEMA` to the raw JSON Schema subset enforced by `@deepseek-ai/dsh-tools`
 * (notably requiring boolean `additionalProperties` on object nodes).
 */
export function buildDshSimParameters(): DshJsonSchema {
  const properties: Record<string, DshJsonSchema> = {};
  for (const [key, rawProp] of Object.entries(SIM_TOOL_INPUT_SCHEMA.properties)) {
    if (key === "cwd") {
      properties[key] = {
        type: "string",
        description: "Workspace/project directory (defaults to the active session workspace).",
      };
    } else if (key === "batch") {
      properties[key] = {
        type: "object",
        additionalProperties: false,
        properties: {
          problems: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: true,
            },
          },
        },
        description: rawProp.description,
      };
    } else if (key === "config") {
      properties[key] = {
        type: "object",
        additionalProperties: true,
        description: rawProp.description,
      };
    } else {
      properties[key] = toDshSchemaProperty(rawProp as Record<string, unknown>);
    }
  }
  return {
    type: "object",
    properties,
    required: ["action"],
    additionalProperties: false,
  };
}

function resolveDshDefaultCwd(
  ctx: DshContext | undefined,
  exec: DshToolExecution | undefined,
): string | undefined {
  const wd = ctx?.get?.("workingDirectory") as DshWorkingDirectoryService | undefined;
  if (!wd || typeof wd !== "object") return undefined;
  if (exec?.agent?.session !== undefined && typeof wd.get === "function") {
    const sessionCwd = wd.get(exec.agent.session);
    if (typeof sessionCwd === "string" && sessionCwd.length > 0) return sessionCwd;
  }
  if (typeof wd.defaultDirectory === "string" && wd.defaultDirectory.length > 0) {
    return wd.defaultDirectory;
  }
  return undefined;
}

export function createDshSimTool(ctx?: DshContext): DshToolDefinition {
  return {
    name: SIM_TOOL_NAME,
    description: SIM_TOOL_DESCRIPTION,
    parameters: buildDshSimParameters(),
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: String(value ?? "") }],
    },
    isConcurrencySafe: (args) => {
      if (!args || typeof args !== "object" || Array.isArray(args)) return false;
      const rec = args as Record<string, unknown>;
      const action = rec.action;
      if (action === "check_tools" && rec.promote === true) return false;
      return typeof action === "string" && READ_ONLY_ACTIONS.has(action);
    },
    async execute(args, exec) {
      if (exec?.signal?.aborted) {
        throw new SimError("sim tool call aborted");
      }
      const defaultCwd = resolveDshDefaultCwd(ctx, exec);
      const merged =
        args && typeof args === "object" && !Array.isArray(args) && args.cwd === undefined && defaultCwd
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

export function apply(ctx: DshContext | undefined): void {
  if (!ctx) return;

  if (typeof ctx.skills?.registerProvider === "function") {
    ctx.skills.registerProvider(() => createDshSkillProvider());
  }

  if (typeof ctx.tools?.register === "function") {
    ctx.tools.register(createDshSimTool(ctx));
  }
}
