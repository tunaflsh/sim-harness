export interface CliIO {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    isTTY: boolean;
    ask?: (prompt: string) => Promise<string>;
    env: NodeJS.ProcessEnv;
    cwd: string;
}
export declare function defaultIO(): CliIO;
export declare function resolveCwd(io: Pick<CliIO, "cwd">, projectArg?: string): string;
export declare function runCli(argv: string[], ioOverride?: Partial<CliIO>): Promise<number>;
