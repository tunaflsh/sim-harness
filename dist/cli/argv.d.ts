import { UsageError } from "../core/errors.js";
export { UsageError };
export declare function splitCsv(values: string[]): string[];
export declare function parseTargets(values: string[]): string[];
export declare function parseIntStrict(raw: string, flag: string): number;
export declare function parsePositiveInt(raw: string, flag: string): number;
export interface ParseSpec {
    booleans?: Set<string>;
    strings?: Set<string>;
    repeatableStrings?: Set<string>;
    multi?: Set<string>;
    aliases?: Record<string, string>;
}
export interface ParsedArgs {
    flags: Record<string, boolean | string | string[]>;
    positionals: string[];
    help: boolean;
}
export declare function parseSubArgs(args: string[], spec: ParseSpec): ParsedArgs;
