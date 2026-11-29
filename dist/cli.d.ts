#!/usr/bin/env node
export interface CliIO {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    isTTY: boolean;
    ask?: (prompt: string) => Promise<string>;
    readStdin?: () => string;
    env: NodeJS.ProcessEnv;
    cwd: string;
}
export declare function runCli(argv: string[], ioOverride?: Partial<CliIO>): Promise<number>;
