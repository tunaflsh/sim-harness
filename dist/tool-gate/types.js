export class ToolReport {
    enabled;
    staged;
    tools_dir;
    skills_dir;
    tools;
    promoted;
    standalone_drafts;
    constructor(opts) {
        this.enabled = opts.enabled;
        this.staged = Boolean(opts.staged);
        this.tools_dir = opts.tools_dir;
        this.skills_dir = opts.skills_dir;
        this.tools = opts.tools ? [...opts.tools] : [];
        this.promoted = opts.promoted ? [...opts.promoted] : [];
        this.standalone_drafts = opts.standalone_drafts ? [...opts.standalone_drafts] : [];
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
            standalone_drafts: this.standalone_drafts.map((d) => ({ ...d })),
        };
    }
}
