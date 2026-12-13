export interface LockOptions {
    timeoutMs?: number;
    staleMs?: number;
    retryMinMs?: number;
    retryMaxMs?: number;
}
/**
 * Best-effort non-blocking lock acquisition using the same payload and ownership protocol
 * as `withFileLock`, so crash recovery and token-checked release stay compatible across callers.
 */
export declare function tryAcquireFileLockSync(lockFilePath: string): string | null;
export declare function releaseFileLockSync(lockFilePath: string, token: string): void;
/**
 * Exclusive advisory lockfile guarding read-modify-write cycles.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export declare function withFileLock<T>(lockFilePath: string, fn: () => T | Promise<T>, options?: LockOptions & {
    displayLabel?: string;
}): Promise<T>;
