export interface CliIO {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    isTTY: boolean;
    ask?: (prompt: string) => Promise<string>;
    cwd: string;
}
export declare function runCli(argv: string[], ioOverride?: Partial<CliIO>): Promise<number>;
