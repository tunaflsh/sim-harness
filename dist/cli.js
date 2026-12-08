#!/usr/bin/env node
import { runCli } from "./cli/commands.js";
import { isDirectMain } from "./core/utils.js";
export { runCli } from "./cli/commands.js";
if (isDirectMain(import.meta.url)) {
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exitCode = code;
    })
        .catch((err) => {
        process.stderr.write(`sim: ${err?.message ?? String(err)}\n`);
        process.exitCode = 2;
    });
}
