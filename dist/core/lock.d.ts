export interface LockOptions {
    timeoutMs?: number;
    staleMs?: number;
    retryMinMs?: number;
    retryMaxMs?: number;
}
/**
 * Exclusive advisory lockfile guarding read-modify-write cycles.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export declare function withFileLock<T>(lockFilePath: string, fn: () => T | Promise<T>, options?: LockOptions & {
    displayLabel?: string;
}): Promise<T>;
