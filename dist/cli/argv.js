import { SimError, UsageError } from "../core/errors.js";
import { cleanList } from "../core/utils.js";
export { UsageError };
export function splitCsv(values) {
    return cleanList(values);
}
export function parseIntStrict(raw, flag) {
    if (!/^-?\d+$/.test(raw.trim())) {
        throw new UsageError(`${flag} must be an integer, got ${JSON.stringify(raw)}`);
    }
    return Number.parseInt(raw.trim(), 10);
}
export function parsePositiveInt(raw, flag) {
    const n = parseIntStrict(raw, flag);
    if (n <= 0) {
        throw new SimError(`${flag} must be a positive integer`);
    }
    return n;
}
export function parseSubArgs(args, spec) {
    const booleans = new Set([...(spec.booleans ?? []), "help"]);
    const strings = new Set([...(spec.strings ?? []), "project"]);
    const repeatableStrings = spec.repeatableStrings ?? new Set();
    const multi = spec.multi ?? new Set();
    const aliases = {
        "-h": "--help",
        "-C": "--project",
        "--cwd": "--project",
        ...(spec.aliases ?? {}),
    };
    const flags = {};
    const positionals = [];
    let i = 0;
    let endOfOpts = false;
    while (i < args.length) {
        const tok = args[i];
        if (endOfOpts) {
            positionals.push(tok);
            i += 1;
            continue;
        }
        if (tok === "--") {
            endOfOpts = true;
            i += 1;
            continue;
        }
        if (!tok.startsWith("-") || tok === "-") {
            positionals.push(tok);
            i += 1;
            continue;
        }
        let flagToken = tok;
        let eqValue;
        const eqIdx = tok.indexOf("=");
        if (eqIdx !== -1) {
            flagToken = tok.slice(0, eqIdx);
            eqValue = tok.slice(eqIdx + 1);
        }
        if (flagToken in aliases) {
            flagToken = aliases[flagToken];
        }
        else if (flagToken.startsWith("--") && flagToken.includes("_")) {
            const kebab = `--${flagToken.slice(2).replace(/_/g, "-")}`;
            flagToken = kebab in aliases ? aliases[kebab] : kebab;
        }
        if (!flagToken.startsWith("--")) {
            throw new UsageError(`unknown option ${JSON.stringify(tok)}`);
        }
        const name = flagToken.slice(2);
        if (booleans.has(name)) {
            if (eqValue !== undefined) {
                const lower = eqValue.trim().toLowerCase();
                if (lower === "true") {
                    flags[name] = true;
                }
                else if (lower === "false") {
                    flags[name] = false;
                }
                else {
                    throw new UsageError(`option --${name} expects true or false, got ${JSON.stringify(eqValue)}`);
                }
            }
            else {
                flags[name] = true;
            }
            i += 1;
            continue;
        }
        if (strings.has(name) || repeatableStrings.has(name)) {
            let val;
            if (eqValue !== undefined) {
                val = eqValue;
                i += 1;
            }
            else {
                if (i + 1 >= args.length) {
                    throw new UsageError(`option --${name} requires a value`);
                }
                val = args[i + 1];
                i += 2;
            }
            if (repeatableStrings.has(name)) {
                const arr = flags[name] ?? [];
                arr.push(val);
                flags[name] = arr;
            }
            else {
                flags[name] = val;
            }
            continue;
        }
        if (multi.has(name)) {
            const arr = flags[name] ?? [];
            if (eqValue !== undefined) {
                arr.push(eqValue);
                flags[name] = arr;
                i += 1;
                continue;
            }
            i += 1;
            let count = 0;
            while (i < args.length && !args[i].startsWith("-")) {
                arr.push(args[i]);
                i += 1;
                count += 1;
            }
            if (count === 0) {
                throw new UsageError(`option --${name} requires at least one value`);
            }
            flags[name] = arr;
            continue;
        }
        throw new UsageError(`unknown option ${JSON.stringify(flagToken)}`);
    }
    return { flags, positionals, help: Boolean(flags.help) };
}
