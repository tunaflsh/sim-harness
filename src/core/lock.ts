import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SimError } from "./errors.js";
import { envPositiveInt, sleepMs } from "./utils.js";

export interface LockOptions {
  timeoutMs?: number;
  staleMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

interface LockPayload {
  pid: number;
  hostname: string;
  createdAt: number;
  token: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means the process exists, owned by another user.
    return code === "EPERM";
  }
}

function parseLockPayload(filePath: string): LockPayload | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.pid === "number" &&
      typeof parsed.hostname === "string" &&
      typeof parsed.createdAt === "number" &&
      typeof parsed.token === "string"
    ) {
      return parsed as LockPayload;
    }
    return null;
  } catch {
    return null;
  }
}

function isLockStale(st: fs.Stats, payload: LockPayload | null, staleMs: number): boolean {
  const now = Date.now();
  const mtimeAge = Math.max(0, now - st.mtimeMs);
  if (mtimeAge >= staleMs) {
    return true;
  }
  if (payload) {
    const createdAge = Math.max(0, now - payload.createdAt);
    if (createdAge >= staleMs) {
      return true;
    }
    if (payload.hostname === os.hostname() && payload.pid !== process.pid && !isPidAlive(payload.pid)) {
      return true;
    }
  }
  return false;
}

function tryRecoverStaleLock(lp: string, expectedIno: number, expectedToken: string | undefined, staleMs: number): void {
  const recoverPath = `${lp}.recover`;
  // Clean up an abandoned recovery guard if older than 5s.
  try {
    const rst = fs.statSync(recoverPath);
    if (Date.now() - rst.mtimeMs > 5000) {
      fs.unlinkSync(recoverPath);
    }
  } catch {
    // ignore
  }

  let rfd: number;
  try {
    rfd = fs.openSync(recoverPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
    fs.closeSync(rfd);
  } catch {
    return;
  }

  try {
    let curStat: fs.Stats;
    try {
      curStat = fs.statSync(lp);
    } catch {
      return;
    }
    if (expectedIno !== 0 && curStat.ino !== expectedIno) {
      return;
    }
    const curPayload = parseLockPayload(lp);
    if (expectedToken !== undefined && curPayload?.token !== expectedToken) {
      return;
    }
    if (isLockStale(curStat, curPayload, staleMs)) {
      try {
        fs.unlinkSync(lp);
      } catch {
        // already removed
      }
    }
  } finally {
    try {
      fs.unlinkSync(recoverPath);
    } catch {
      // ignore
    }
  }
}

/**
 * Exclusive advisory lockfile guarding read-modify-write cycles.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export async function withFileLock<T>(
  lockFilePath: string,
  fn: () => T | Promise<T>,
  options: LockOptions & { displayLabel?: string } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? envPositiveInt("SIM_LOCK_TIMEOUT_MS", 15_000);
  const staleMs = options.staleMs ?? envPositiveInt("SIM_LOCK_STALE_MS", 30_000);
  const retryMinMs = options.retryMinMs ?? 15;
  const retryMaxMs = options.retryMaxMs ?? 50;
  const displayLabel = options.displayLabel ?? lockFilePath;

  fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
  const token = crypto.randomBytes(12).toString("hex");
  const payload: LockPayload = {
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: Date.now(),
    token,
  };
  const payloadText = JSON.stringify(payload) + "\n";
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = fs.openSync(lockFilePath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
      let wrote = false;
      try {
        fs.writeFileSync(fd, payloadText, "utf8");
        wrote = true;
      } finally {
        fs.closeSync(fd);
        if (!wrote) {
          try {
            fs.unlinkSync(lockFilePath);
          } catch {
            // ignore
          }
        }
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw err;
      }

      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(lockFilePath);
      } catch {
        continue;
      }
      const existing = parseLockPayload(lockFilePath);
      if (isLockStale(st, existing, staleMs)) {
        tryRecoverStaleLock(lockFilePath, st.ino, existing?.token, staleMs);
        continue;
      }

      if (Date.now() >= deadline) {
        const owner = existing ? ` (held by pid ${existing.pid} on ${existing.hostname})` : "";
        throw new SimError(
          `timed out waiting for lock ${displayLabel} after ${timeoutMs}ms${owner}; ` +
            `if no other sim process is running, remove ${displayLabel}`,
        );
      }

      const delay = retryMinMs + Math.floor(Math.random() * Math.max(1, retryMaxMs - retryMinMs + 1));
      await sleepMs(delay);
    }
  }

  try {
    return await fn();
  } finally {
    const current = parseLockPayload(lockFilePath);
    // Only unlink if we can positively confirm this lockfile still belongs to us.
    // Never unlink when `current === null`, as another holder may have just created
    // a fresh 0-byte lockfile after stale recovery and not yet written its payload.
    if (current && current.token === token) {
      try {
        fs.unlinkSync(lockFilePath);
      } catch {
        // ignore if already removed
      }
    }
  }
}
