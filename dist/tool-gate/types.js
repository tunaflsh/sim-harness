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
export class ToolReport {
    enabled;
    staged;
    tools_dir;
    skills_dir;
    tools;
    promoted;
    orphan_drafts;
    constructor(opts) {
        this.enabled = opts.enabled;
        this.staged = Boolean(opts.staged);
        this.tools_dir = opts.tools_dir;
        this.skills_dir = opts.skills_dir;
        this.tools = opts.tools ? [...opts.tools] : [];
        this.promoted = opts.promoted ? [...opts.promoted] : [];
        this.orphan_drafts = opts.orphan_drafts ? [...opts.orphan_drafts] : [];
    }
    get ok() {
        return this.tools.every((t) => t.ok);
    }
    get failing() {
        return this.tools.filter((t) => !t.ok);
    }
    failureMessage() {
        const bad = this.failing;
        if (bad.length === 0) {
            return "";
        }
        const names = bad
            .map((t) => (t.problem === "missing SKILL.md" ? t.name : `${t.name} (${t.problem})`))
            .join(", ");
        return `Undocumented tool(s) in ${this.tools_dir}/: ${names}.`;
    }
    toDict() {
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
