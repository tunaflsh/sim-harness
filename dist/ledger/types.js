export const LEDGER_VERSION = 1;
export const VERDICTS = ["falsified", "partial", "fixed", "regressed"];
export const REQUIRED_TEXT_FIELDS = ["what", "observed"];
export const SOFT_LIMIT_CHARS = 280;
export const BRIEFING_FIELD_LIMIT = 240; // per-field truncation inside the briefing
export const VERDICT_MARK = {
    falsified: "✗",
    partial: "◐",
    fixed: "✓",
    regressed: "↺",
};
export function isVerdict(value) {
    return typeof value === "string" && VERDICTS.includes(value);
}
