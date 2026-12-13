import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { lockPath, withProjectLock } from "../src/config.js";
import { SimError } from "../src/core/errors.js";
import { envPositiveInt } from "../src/core/utils.js";
import { PULL_RULE } from "../src/ledger/render.js";
import { idNum, loadLedger } from "../src/ledger/store.js";
import { loadQueue } from "../src/queue.js";
import { END, extractBlock, START } from "../src/sync/fenced-sync.js";
import { assertOk, copyToyProject, makeTempDir, rmDir, runCliAsync, runCliSync } from "./helpers.js";

test("parallel sim record (stage and promote) processes do not clobber next_id, queue.json, or ledger.json", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));

  const N = 12;
  const queued = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      runCliAsync(dir, [
        "record",
        "--name",
        `Parallel problem ${i}`,
        "--what",
        `Approach ${i}`,
        "--observed",
        `Obs ${i}`,
        "--verdict",
        "falsified",
      ]),
    ),
  );

  for (const r of queued) {
    assert.equal(r.status, 0, `parallel worker failed:\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }

  const queue = loadQueue(dir);
  assert.equal(queue.items.length, N);
  assert.equal(queue.next_id, N + 1);

  const promoted = await Promise.all(
    Array.from({ length: N }, (_, i) => runCliAsync(dir, ["record", `Q${i + 1}`, "--promote"])),
  );
  for (const r of promoted) {
    assert.equal(r.status, 0, `parallel promote failed:\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }

  const ledger = loadLedger(dir);
  assert.equal(ledger.problems.length, N);
  assert.equal(ledger.next_id, N + 1);
  assert.deepEqual(
    ledger.problems.map((p) => p.id).sort((a, b) => idNum(a) - idNum(b)),
    Array.from({ length: N }, (_, i) => `P${i + 1}`),
  );

  const summary = assertOk(runCliSync(dir, ["summary"])).stdout;
  for (let i = 1; i <= N; i++) {
    assert.ok(summary.includes(`**P${i}**`), `sim summary missing P${i}`);
  }
  const blk = extractBlock(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"))!;
  assert.ok(blk.includes(PULL_RULE));

  // Lockfile must be cleaned up after completion.
  assert.equal(fs.existsSync(lockPath(dir)), false);
});

test("parallel sim record --promote processes updating the same problem preserve every attempt", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  assertOk(
    runCliSync(dir, [
      "record",
      "--name",
      "Shared contention bug",
      "--what",
      "Seed attempt",
      "--observed",
      "Seed",
      "--verdict",
      "falsified",
      "--promote",
    ]),
  );

  const N = 8;
  const queued = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      runCliAsync(dir, [
        "record",
        "--id",
        "P1",
        "--what",
        `Worker ${i}`,
        "--observed",
        `Obs ${i}`,
        "--verdict",
        "partial",
      ]),
    ),
  );
  for (const r of queued) {
    assert.equal(r.status, 0, r.stderr);
  }

  const results = await Promise.all(
    Array.from({ length: N }, (_, i) => runCliAsync(dir, ["record", `Q${i + 1}`, "--promote"])),
  );

  for (const r of results) {
    assert.equal(r.status, 0, r.stderr);
  }

  const ledger = loadLedger(dir);
  assert.equal(ledger.problems.length, 1);
  assert.equal(ledger.problems[0].attempts.length, N + 1);
  assert.deepEqual(
    ledger.problems[0].attempts.map((a) => a.attempt),
    Array.from({ length: N + 1 }, (_, i) => i + 1),
  );
  assert.equal(fs.existsSync(lockPath(dir)), false);
});

test("stale lock recovery cleans up dead-PID and expired-age lockfiles", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  fs.mkdirSync(path.join(dir, ".sim"), { recursive: true });
  const lp = lockPath(dir);

  // 1. Dead local PID lockfile (obtain a guaranteed-exited PID dynamically)
  const exitedChild = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(typeof exitedChild.pid === "number" && exitedChild.pid > 0);
  fs.writeFileSync(
    lp,
    JSON.stringify({ pid: exitedChild.pid, hostname: os.hostname(), createdAt: Date.now(), token: "dead-token" }),
    "utf8",
  );
  let ran = false;
  await withProjectLock(dir, () => {
    ran = true;
  }, { timeoutMs: 2000, staleMs: 60_000 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lp), false);

  // 1b. Dangling symlink at .sim/.lock must recover cleanly instead of busy-spinning
  fs.symlinkSync(path.join(dir, "does-not-exist"), lp);
  ran = false;
  await withProjectLock(dir, () => {
    ran = true;
  }, { timeoutMs: 500, staleMs: 60_000, retryMinMs: 5, retryMaxMs: 10 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lp), false);

  // 1c. Waiting >= staleMs before acquisition must stamp a fresh createdAt so a second waiter cannot steal the live lock
  const prevEnv = process.env.SIM_LOCK_STALE_MS;
  process.env.SIM_LOCK_STALE_MS = "0.5";
  assert.equal(envPositiveInt("SIM_LOCK_STALE_MS", 30_000), 30_000);
  if (prevEnv === undefined) {
    delete process.env.SIM_LOCK_STALE_MS;
  } else {
    process.env.SIM_LOCK_STALE_MS = prevEnv;
  }

  let acquiredAt = 0;
  let stampedCreatedAt = 0;
  const holder = withProjectLock(
    dir,
    async () => {
      await new Promise((r) => setTimeout(r, 90));
    },
    { timeoutMs: 1000, staleMs: 500, retryMinMs: 5, retryMaxMs: 10 },
  );
  await new Promise((r) => setTimeout(r, 20));
  const waiter = withProjectLock(
    dir,
    () => {
      acquiredAt = Date.now();
      const parsed = JSON.parse(fs.readFileSync(lp, "utf8")) as { createdAt: number };
      stampedCreatedAt = parsed.createdAt;
    },
    { timeoutMs: 1000, staleMs: 80, retryMinMs: 5, retryMaxMs: 10 },
  );
  await Promise.all([holder, waiter]);
  assert.ok(Math.abs(acquiredAt - stampedCreatedAt) < 50, "createdAt must be stamped at acquisition time, not before waiting");

  // 2. Expired lockfile from another host (cannot check PID locally -> relies on age)
  fs.writeFileSync(
    lp,
    JSON.stringify({ pid: 1234, hostname: "remote-worker-xyz", createdAt: Date.now() - 120_000, token: "old-token" }),
    "utf8",
  );
  const oldTime = new Date(Date.now() - 120_000);
  fs.utimesSync(lp, oldTime, oldTime);

  ran = false;
  await withProjectLock(dir, () => {
    ran = true;
  }, { timeoutMs: 2000, staleMs: 1000 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lp), false);
});

test("withProjectLock times out cleanly when another live holder keeps the lock", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  fs.mkdirSync(path.join(dir, ".sim"), { recursive: true });
  const lp = lockPath(dir);

  // Lock held by current live PID (or another host with fresh timestamp)
  fs.writeFileSync(
    lp,
    JSON.stringify({ pid: process.pid, hostname: os.hostname(), createdAt: Date.now(), token: "live-holder" }),
    "utf8",
  );

  await assert.rejects(
    () => withProjectLock(dir, () => {}, { timeoutMs: 120, staleMs: 60_000, retryMinMs: 10, retryMaxMs: 20 }),
    (err: unknown) => err instanceof SimError && err.message.includes("timed out waiting for lock .sim/.lock"),
  );
  // Original lockfile owned by the other holder was NOT removed.
  assert.equal(fs.existsSync(lp), true);
});

test("withProjectLock never unlinks a 0-byte replacement lockfile created by another holder", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  const lp = lockPath(dir);

  await withProjectLock(dir, () => {
    // Simulate lock expiration + another holder atomically creating a fresh 0-byte lockfile mid-write.
    fs.writeFileSync(lp, "");
  });
  assert.equal(fs.existsSync(lp), true, "finally must not unlink a 0-byte lockfile it cannot verify as its own");
});

test("parallel sim init reconfigurations serialize cleanly without clobbering config.json or AGENTS.md", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));

  const [r1, r2] = await Promise.all([
    runCliAsync(dir, ["init", "--tools-dir", "scripts"]),
    runCliAsync(dir, ["init", "--summary-budget-chars", "8000"]),
  ]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);

  const cfg = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.tools_dir, "scripts");
  assert.equal(cfg.summary_budget_chars, 8000);
  assert.deepEqual(cfg.sync_targets, ["AGENTS.md"]);

  const agentsText = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.equal(agentsText.split(START).length - 1, 1, "AGENTS.md must contain exactly one SIM:START fence");
  assert.equal(agentsText.split(END).length - 1, 1, "AGENTS.md must contain exactly one SIM:END fence");
  const blk = extractBlock(agentsText);
  assert.ok(blk !== null && blk.includes(PULL_RULE));
  assert.equal(fs.existsSync(lockPath(dir)), false);
});
