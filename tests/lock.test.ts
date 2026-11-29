import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { lockPath, SimError, withProjectLock } from "../src/config.js";
import * as led from "../src/ledger.js";
import { extractBlock } from "../src/sync.js";
import { assertOk, copyToyProject, makeTempDir, rmDir, runCliAsync, runCliSync } from "./helpers.js";

test("parallel sim log processes do not clobber next_id, ledger.json, or AGENTS.md", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init", "--push-max-chars", "6000"]));

  const N = 12;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      runCliAsync(dir, [
        "log",
        "--name",
        `Parallel problem ${i}`,
        "--hypothesis",
        `Hyp ${i}`,
        "--change",
        `Chg ${i}`,
        "--predicted",
        `Pred ${i}`,
        "--observed",
        `Obs ${i}`,
        "--verdict",
        "falsified",
      ]),
    ),
  );

  for (const r of results) {
    assert.equal(r.status, 0, `parallel worker failed:\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }

  const ledger = led.loadLedger(dir);
  assert.equal(ledger.problems.length, N);
  assert.equal(ledger.next_id, N + 1);
  assert.deepEqual(
    ledger.problems.map((p) => p.id).sort((a, b) => led.idNum(a) - led.idNum(b)),
    Array.from({ length: N }, (_, i) => `P${i + 1}`),
  );

  const blk = extractBlock(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"))!;
  for (let i = 1; i <= N; i++) {
    assert.ok(blk.includes(`**P${i}**`), `AGENTS.md missing P${i}`);
  }

  // Lockfile must be cleaned up after completion.
  assert.equal(fs.existsSync(lockPath(dir)), false);
});

test("parallel sim log processes updating the same problem preserve every attempt", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  assertOk(
    runCliSync(dir, [
      "log",
      "--name",
      "Shared contention bug",
      "--hypothesis",
      "Seed",
      "--change",
      "Seed",
      "--predicted",
      "Seed",
      "--observed",
      "Seed",
      "--verdict",
      "falsified",
    ]),
  );

  const N = 8;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      runCliAsync(dir, [
        "log",
        "--id",
        "P1",
        "--hypothesis",
        `Worker ${i}`,
        "--change",
        `Change ${i}`,
        "--predicted",
        `Pred ${i}`,
        "--observed",
        `Obs ${i}`,
        "--verdict",
        "partial",
      ]),
    ),
  );

  for (const r of results) {
    assert.equal(r.status, 0, r.stderr);
  }

  const ledger = led.loadLedger(dir);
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

  // 1. Dead local PID lockfile
  fs.writeFileSync(
    lp,
    JSON.stringify({ pid: 999_999, hostname: os.hostname(), createdAt: Date.now(), token: "dead-token" }),
    "utf8",
  );
  let ran = false;
  await withProjectLock(dir, () => {
    ran = true;
  }, { timeoutMs: 2000, staleMs: 60_000 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lp), false);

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

test("parallel sim init reconfigurations serialize cleanly without clobbering each other", async (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));

  const [r1, r2] = await Promise.all([
    runCliAsync(dir, ["init", "--meta-fields", "reference"]),
    runCliAsync(dir, ["init", "--push-max-chars", "4200"]),
  ]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);

  const cfg = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "config.json"), "utf8"));
  assert.deepEqual(cfg.meta_fields, ["reference"]);
  assert.equal(cfg.push_max_chars, 4200);
});
