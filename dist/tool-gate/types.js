export class ToolReport {
    enabled;
    staged;
    tools_dir;
    skills_dir;
    tools;
    skills;
    promoted;
    standalone_drafts;
    constructor(opts) {
        this.enabled = opts.enabled;
        this.staged = Boolean(opts.staged);
        this.tools_dir = opts.tools_dir;
        this.skills_dir = opts.skills_dir;
        this.tools = opts.tools ? [...opts.tools] : [];
        this.skills = opts.skills ? [...opts.skills] : [];
        this.promoted = opts.promoted ? [...opts.promoted] : [];
        this.standalone_drafts = opts.standalone_drafts ? [...opts.standalone_drafts] : [];
    }
    get ok() {
        return this.tools.every((t) => t.ok) && this.skills.every((s) => s.ok);
    }
    get failing() {
        return this.tools.filter((t) => !t.ok);
    }
    get failingSkills() {
        return this.skills.filter((s) => !s.ok);
    }
    failureMessage() {
        const parts = [];
        const badTools = this.failing;
        if (badTools.length > 0) {
            const names = badTools
                .map((t) => (t.problem === "missing SKILL.md" ? t.name : `${t.name} (${t.problem})`))
                .join(", ");
            parts.push(`Undocumented tool(s) in ${this.tools_dir}/: ${names}.`);
        }
        const badSkills = this.failingSkills;
        if (badSkills.length > 0) {
            const names = badSkills
                .map((s) => (s.problem === "missing SKILL.md" ? s.name : `${s.name} (${s.problem})`))
                .join(", ");
            parts.push(`Invalid skill(s) in ${this.skills_dir}/: ${names}.`);
        }
        return parts.join(" ");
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
            skills: this.skills.map((s) => ({ ...s })),
            promoted: this.promoted.map((p) => ({ ...p })),
            standalone_drafts: this.standalone_drafts.map((d) => ({ ...d })),
        };
    }
}
