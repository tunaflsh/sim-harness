export declare function findPackageRoot(fromMetaUrl: string): string;
/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments, even when the target file does not exist yet.
 */
export declare function realpathSafe(targetPath: string): string;
export declare function safeRelpath(root: string, rel: string, what?: string): string;
export declare function atomicWrite(filePath: string, text: string): void;
export declare function readJson(filePath: string): unknown;
export declare function writeJson(filePath: string, data: unknown): void;
export declare function readOptional(filePath: string): string | null;
export declare function isExistingFile(filePath: string): boolean;
export declare function fileSize(filePath: string): number | null;
