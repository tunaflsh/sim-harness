export interface SplitFrontmatterResult {
    frontmatter: Record<string, string>;
    body: string;
    endLine: number;
}
/**
 * Split and parse a leading `---` YAML frontmatter block (flat `key: value` subset)
 * alongside the remaining Markdown body and closing delimiter line index.
 * Returns `null` if missing or unterminated.
 */
export declare function splitFrontmatter(input: string): SplitFrontmatterResult | null;
/**
 * Parse the leading `---` YAML frontmatter block (flat `key: value` subset).
 * Supports plain/quoted scalars (including multi-line plain scalars and trailing
 * comments) and `|` / `>` block scalars. Returns `null` if missing or unterminated.
 */
export declare function parseFrontmatter(input: string): Record<string, string> | null;
export declare function validateSkill(skillPath: string, expectedName: string): {
    ok: boolean;
    problem: string;
    description: string;
};
