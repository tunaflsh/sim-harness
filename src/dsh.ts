import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as path from "node:path";

import { SimError } from "./core/errors.js";
import { findPackageRoot } from "./core/fs.js";
import { isPlainObject } from "./core/utils.js";
import {
  executeSimTool,
  READ_ONLY_SIM_TOOLS,
  SIM_TOOL_DEFINITIONS,
  type McpToolDefinition,
} from "./mcp.js";
import { splitFrontmatter } from "./tool-gate/frontmatter.js";

/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export const name = "sim-harness";

export const inject = ["skills", "tools"] as const;

export const BUNDLED_SKILL_RANK = 600;

export function packageRoot(): string {
  return findPackageRoot(import.meta.url);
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

export const DSH_TOOL_PREFIX = "sim_";

/**
 * Parse a SKILL.md file into validated frontmatter metadata and its trimmed Markdown body.
 */
function parseSkillMarkdown(raw: string, relLabel: string): { name: string; description: string; content: string } {
  const parsed = splitFrontmatter(raw);
  if (!parsed || !parsed.frontmatter.name || !parsed.frontmatter.description) {
    throw new SimError(`${relLabel} must declare name and description YAML frontmatter`);
  }
  return {
    name: parsed.frontmatter.name,
    description: parsed.frontmatter.description,
    content: parsed.body.trim(),
  };
}

/**
 * Create the DSH SkillProvider serving all bundled `skills/<dir>/SKILL.md` skills.
 */
export function createDshSkillProvider(): DshSkillProvider {
  const root = skillsRoot();
  const invocation: DshSkillInvocation = {
    modelInvocable: true,
    userInvocable: true,
  };

  const entries = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "SKILL.md")))
    .sort((a, b) => a.name.localeCompare(b.name));

  const byLocator = new Map<
    string,
    { candidate: DshSkillCandidate; skillFile: string; relLabel: string; resourceBase: DshSkillResourceBase }
  >();
  const byName = new Map<
    string,
    { candidate: DshSkillCandidate; skillFile: string; relLabel: string; resourceBase: DshSkillResourceBase }
  >();
  const candidates: DshSkillCandidate[] = [];

  for (const entry of entries) {
    const skillDir = path.join(root, entry.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    const relLabel = `skills/${entry.name}/SKILL.md`;
    const initial = parseSkillMarkdown(fs.readFileSync(skillFile, "utf8"), relLabel);
    const resourceBase: DshSkillResourceBase = {
      kind: "directory",
      path: skillDir,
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
    const record = { candidate, skillFile, relLabel, resourceBase };
    candidates.push(candidate);
    byLocator.set(skillFile, record);
    byName.set(initial.name, record);
  }

  return {
    name,
    list: () => Promise.resolve([...candidates]),
    async get(candidate) {
      const record = byLocator.get(candidate.locator) ?? byName.get(candidate.name);
      if (!record) {
        return undefined;
      }
      const raw = await fsPromises.readFile(record.skillFile, "utf8");
      const parsed = parseSkillMarkdown(raw, record.relLabel);
      return {
        name: parsed.name,
        description: parsed.description,
        invocation,
        provider: name,
        source: "bundled",
        resourceBase: record.resourceBase,
        path: record.skillFile,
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
  if (out.type === "array" && isPlainObject(prop.items)) {
    out.items = toDshSchemaProperty(prop.items);
  }
  if (out.type === "object") {
    if (isPlainObject(prop.properties)) {
      const props: Record<string, DshJsonSchema> = {};
      for (const [k, v] of Object.entries(prop.properties)) {
        if (isPlainObject(v)) {
          props[k] = toDshSchemaProperty(v);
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
 * Convert an MCP tool definition's inputSchema to the raw JSON Schema subset enforced by
 * `@deepseek-ai/dsh-tools` (notably boolean `additionalProperties` and optional `cwd`).
 */
export function buildDshToolParameters(def: McpToolDefinition): DshJsonSchema {
  const properties: Record<string, DshJsonSchema> = {};
  for (const [key, rawProp] of Object.entries(def.inputSchema.properties)) {
    if (key === "cwd") {
      properties[key] = {
        type: "string",
        description: "Workspace/project directory (defaults to the active session workspace).",
      };
    } else {
      properties[key] = toDshSchemaProperty(rawProp);
    }
  }
  return {
    type: "object",
    properties,
    required: def.inputSchema.required.filter((k) => k !== "cwd"),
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

export function createDshSimTools(ctx?: DshContext): DshToolDefinition[] {
  return SIM_TOOL_DEFINITIONS.map((def) => {
    const dshName = `${DSH_TOOL_PREFIX}${def.name}`;
    const readOnly = READ_ONLY_SIM_TOOLS.has(def.name);
    return {
      name: dshName,
      description: def.description,
      parameters: buildDshToolParameters(def),
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: String(value ?? "") }],
      },
      isConcurrencySafe: (args) => {
        if (readOnly) return true;
        if (def.name === "check_tools") {
          return !(isPlainObject(args) && (Boolean(args.promote) || Boolean(args.dismiss)));
        }
        return false;
      },
      async execute(args, exec) {
        if (exec?.signal?.aborted) {
          throw new SimError(`${dshName} tool call aborted`);
        }
        const defaultCwd = resolveDshDefaultCwd(ctx, exec);
        const result = await executeSimTool(def.name, args, { defaultCwd, channel: "dsh" });
        if (result.isError) {
          throw new SimError(result.text);
        }
        return result.text;
      },
    };
  });
}

export function apply(ctx: DshContext | undefined): void {
  if (!ctx) return;

  if (typeof ctx.skills?.registerProvider === "function") {
    ctx.skills.registerProvider(() => createDshSkillProvider());
  }

  if (typeof ctx.tools?.register === "function") {
    for (const tool of createDshSimTools(ctx)) {
      ctx.tools.register(tool);
    }
  }
}
