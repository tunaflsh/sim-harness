import { SIM_DIR } from "../config/constants.js";

export const SCRIPT_EXTENSIONS = new Set([
  ".py",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".rb",
  ".pl",
  ".ps1",
  ".lua",
  ".php",
  ".r",
  ".jl",
  ".tcl",
  ".awk",
  ".bat",
  ".cmd",
]);

export const IGNORED_NAMES = new Set(["__pycache__", "__init__.py", "node_modules", "LICENSE", "Makefile"]);
export const IGNORED_SUFFIXES = [".md", ".pyc", ".pyo", ".swp", ".swo", ".bak", ".orig", ".tmp", "~"];
export const SKILL_FILE = "SKILL.md";
export const SKILL_DRAFTS_DIR = `${SIM_DIR}/skill-drafts`;

export interface DraftStatus {
  path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string;
}

export interface PromotedSkill {
  name: string;
  from: string; // relative to project root, posix separators
  to: string; // relative to project root, posix separators
}

export interface ToolStatus {
  name: string;
  path: string; // relative to project root, posix separators
  skill_path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string; // "" | "missing SKILL.md" | "invalid SKILL.md: ..."
  description: string;
  draft?: DraftStatus;
}

export interface ToolReportDict {
  ok: boolean;
  enabled: boolean;
  staged: boolean;
  tools_dir: string;
  skills_dir: string;
  tools: ToolStatus[];
  promoted: PromotedSkill[];
  orphan_drafts: string[];
}

export interface CheckToolsOptions {
  staged?: boolean;
  promote?: boolean;
  skill?: string;
}

export class ToolReport {
  readonly enabled: boolean;
  readonly staged: boolean;
  readonly tools_dir: string;
  readonly skills_dir: string;
  readonly tools: ToolStatus[];
  readonly promoted: PromotedSkill[];
  readonly orphan_drafts: string[];

  constructor(opts: {
    enabled: boolean;
    tools_dir: string;
    skills_dir: string;
    staged?: boolean;
    tools?: ToolStatus[];
    promoted?: PromotedSkill[];
    orphan_drafts?: string[];
  }) {
    this.enabled = opts.enabled;
    this.staged = Boolean(opts.staged);
    this.tools_dir = opts.tools_dir;
    this.skills_dir = opts.skills_dir;
    this.tools = opts.tools ? [...opts.tools] : [];
    this.promoted = opts.promoted ? [...opts.promoted] : [];
    this.orphan_drafts = opts.orphan_drafts ? [...opts.orphan_drafts] : [];
  }

  get ok(): boolean {
    return this.tools.every((t) => t.ok);
  }

  get failing(): ToolStatus[] {
    return this.tools.filter((t) => !t.ok);
  }

  failureMessage(): string {
    const bad = this.failing;
    if (bad.length === 0) {
      return "";
    }
    const names = bad
      .map((t) => (t.problem === "missing SKILL.md" ? t.name : `${t.name} (${t.problem})`))
      .join(", ");
    return `Undocumented tool(s) in ${this.tools_dir}/: ${names}.`;
  }

  toDict(): ToolReportDict {
    return {
      ok: this.ok,
      enabled: this.enabled,
      staged: this.staged,
      tools_dir: this.tools_dir,
      skills_dir: this.skills_dir,
      tools: this.tools.map((t) => ({
        ...t,
        ...(t.draft ? { draft: { ...t.draft } } : {}),
      })),
      promoted: this.promoted.map((p) => ({ ...p })),
      orphan_drafts: [...this.orphan_drafts],
    };
  }
}
