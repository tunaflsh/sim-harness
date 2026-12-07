import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { SimError } from "../src/config.js";
import * as led from "../src/ledger.js";
import { assertOk, copyToyProject, makeTempDir, rmDir, runCliSync, ts } from "./helpers.js";

function sampleBatch() {
  return {
    problems: [
      {
        name: "Reflection pass dark on case_04",
        tags: ["vulkan", "reflections"],
        meta: { repro: "run_case 04" },
        attempts: [
          {
            what: "Flipped projection Y suspecting missing Vulkan viewport Y-flip",
            predicted: "Orientation matches ref",
            observed: "Geometry inverted; still dark",
            verdict: "falsified",
            files: ["src/reflection.cpp"],
            evidence: ["captures/p1_a1.png"],
            timestamp: ts(1),
          },
          {
            what: "Switched reflection target format to R8G8B8A8_SRGB for sRGB transfer",
            observed: "Output matches reference within 0.5% PSNR",
            verdict: "fixed",
            files: ["src/reflection.cpp"],
            timestamp: ts(2),
          },
        ],
      },
      {
        name: "Shadow cascade seam at chunk edge",
        tags: ["shadows"],
        meta: { zone: "near" },
        attempts: [
          {
            what: "Lowered cascade split lambda from 0.8 to 0.5",
            observed: "Seam shifted closer to camera",
            verdict: "falsified",
            reverted: false,
            timestamp: ts(3),
          },
        ],
      },
    ],
  };
}

test("importBatch atomically validates entire batch without mutating input ledger on error", () => {
  const ledger = led.newLedger("demo");
  const badBatch = {
    problems: [
      sampleBatch().problems[0],
      {
        name: "Broken item",
        attempts: [
          {
            what: "tried fix",
            observed: "   ", // invalid empty observed
            verdict: "falsified",
          },
        ],
      },
    ],
  };

  assert.throws(() => led.importBatch(ledger, badBatch), (err: unknown) => {
    return err instanceof SimError && err.message.includes("problems[1].attempts[0]") && err.message.includes("observed");
  });
  assert.equal(ledger.problems.length, 0);
  assert.equal(ledger.next_id, 1);

  // Rejects new problem with zero attempts (evaluated-only invariant)
  assert.throws(
    () => led.importBatch(ledger, { problems: [{ name: "Untested TODO", attempts: [] }] }),
    /at least one evaluated attempt/,
  );
});

test("sim import --dry-run validates and reports without touching disk, then real import with --archive-resolved updates ledger", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir);

  assertOk(runCliSync(dir, ["init"]));
  const batchPath = path.join(dir, "batch.json");
  fs.writeFileSync(batchPath, JSON.stringify(sampleBatch(), null, 2), "utf8");

  const ledgerBefore = fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8");
  const agentsBefore = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");

  // Dry run
  const dry = assertOk(runCliSync(dir, ["import", batchPath, "--dry-run", "--archive-resolved", "--json"]));
  const dryData = JSON.parse(dry.stdout);
  assert.equal(dryData.dry_run, true);
  assert.equal(dryData.problems_created, 2);
  assert.equal(dryData.attempts_added, 3);
  assert.equal(dryData.archived_count, 1); // P1 latest verdict is 'fixed', P2 is 'falsified'
  assert.equal(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8"), ledgerBefore);
  assert.equal(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), agentsBefore);

  // Real import with --archive-resolved
  const res = assertOk(runCliSync(dir, ["import", batchPath, "--archive-resolved"]));
  assert.match(res.stdout, /Imported: 2 created, 0 updated, 3 attempt\(s\) added \(0 skipped\), 1 archived/);
  assert.equal(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), agentsBefore);

  const ledgerAfter = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8")) as led.Ledger;
  assert.equal(ledgerAfter.problems.length, 2);
  assert.deepEqual(ledgerAfter.problems[0].meta, { repro: "run_case 04" });
  assert.deepEqual(ledgerAfter.problems[1].meta, { zone: "near" });
  assert.equal(ledgerAfter.problems[0].archived, true); // P1 archived because latest attempt is fixed
  assert.equal(ledgerAfter.problems[0].updated_at, ts(2));
  assert.equal(ledgerAfter.problems[0].attempts[0].reverted, true); // falsified defaults reverted: true
  assert.equal(ledgerAfter.problems[0].attempts[1].reverted, false); // fixed defaults reverted: false
  assert.equal("predicted" in ledgerAfter.problems[0].attempts[1], false);
  assert.equal(ledgerAfter.problems[1].archived, false); // P2 stays unarchived
  assert.equal(ledgerAfter.problems[1].attempts[0].reverted, false); // explicit reverted: false respected

  // Empty batch succeeds cleanly with zero changes
  const emptyRes = assertOk(runCliSync(dir, ["import", "-", "--json"], { input: JSON.stringify({ problems: [] }) }));
  assert.equal(JSON.parse(emptyRes.stdout).problems_created, 0);

  // `sim summary` shows P2 (unarchived) and omits P1 (archived)
  const summary = assertOk(runCliSync(dir, ["summary"])).stdout;
  assert.ok(summary.includes("Shadow cascade seam at chunk edge"));
  assert.equal(summary.includes("Reflection pass dark on case_04"), false);

  // Re-importing the exact same batch deduplicates everything cleanly (no-op: 0 updated, 0 newly archived)
  const res2 = assertOk(runCliSync(dir, ["import", batchPath, "--archive-resolved", "--json"]));
  const data2 = JSON.parse(res2.stdout);
  assert.equal(data2.problems_created, 0);
  assert.equal(data2.problems_updated, 0);
  assert.equal(data2.attempts_added, 0);
  assert.equal(data2.attempts_skipped, 3);
  assert.equal(data2.archived_count, 0);
});

test("sim import deduplicates normalized names within the same batch and supports stdin (-)", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir);
  assertOk(runCliSync(dir, ["init"]));

  const batch = [
    {
      name: "Loader race condition",
      attempts: [
        {
          what: "Added mutex suspecting missing lock",
          observed: "Still races on shutdown",
          verdict: "partial",
          timestamp: ts(1),
        },
      ],
    },
    {
      name: "  loader RACE, condition!! ",
      tags: ["concurrency"],
      attempts: [
        {
          what: "Joined worker thread in destructor before freeing queue",
          predicted: "Zero TSAN warnings",
          observed: "Clean 500-run stress test",
          verdict: "fixed",
          timestamp: ts(2),
        },
      ],
    },
  ];

  const r = assertOk(runCliSync(dir, ["import", "-", "--json"], { input: JSON.stringify(batch) }));
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.problems_created, 1);
  assert.equal(summary.attempts_added, 2);
  assert.equal(summary.archived_count, 0);

  const ledger = led.loadLedger(dir);
  assert.equal(ledger.problems.length, 1);
  assert.equal(ledger.problems[0].archived, false);
  assert.deepEqual(ledger.problems[0].tags, ["concurrency"]);
  assert.equal(ledger.problems[0].attempts.length, 2);
});

test("importBatch validates ISO timestamps, preserves updated_at, and warns on new attempts into archived problem", () => {
  const ledger = led.newLedger("demo");
  // Rejects unparseable timestamp
  assert.throws(
    () =>
      led.importBatch(ledger, {
        problems: [
          {
            name: "Bad ts",
            attempts: [
              {
                what: "w",
                observed: "o",
                verdict: "fixed",
                timestamp: "not-a-date",
              },
            ],
          },
        ],
      }),
    /valid ISO timestamp/,
  );

  // Never regresses updated_at backwards when importing older historical attempts
  led.logAttempt(ledger, {
    name: "Existing bug",
    what: "w1",
    observed: "o1",
    verdict: "falsified",
    now: ts(1),
  });
  ledger.problems[0].updated_at = ts(20);
  led.archiveProblem(ledger, "P1", ts(25));

  const res = led.importBatch(ledger, {
    problems: [
      {
        id: "P1",
        attempts: [
          {
            what: "w2",
            observed: "o2",
            verdict: "partial",
            timestamp: ts(5),
          },
        ],
      },
    ],
  });
  assert.equal(res.problems_updated, 1);
  assert.equal(res.ledger.problems[0].updated_at, ts(25));
  assert.equal(res.ledger.problems[0].archived, true);
  assert.ok(res.warnings.some((w) => w.includes("P1 is archived") && w.includes("archived=true")));
});
