import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { classify, isStale, type Attempt, type LaneResult, type Lanes } from "./runtime-lanes.ts";

const lanes: Lanes = { a: { a1: "", a2: "" }, b: { b1: "" } };
const repo = { name: "solid", sha: "abc" };

/** Results of every lane for one attempt, where the suites in `failed` failed. */
function attempt(name: Attempt, failed: string[] = []): LaneResult[] {
  return Object.entries(lanes).map(([lane, suites]) => ({
    ...repo,
    attempt: name,
    lane,
    runAttempt: 1,
    suites: Object.fromEntries(
      Object.keys(suites).map((s) => [s, { passed: !failed.includes(s), planned: 3, reported: 3 }]),
    ),
  }));
}

const outcome = (...results: LaneResult[][]) => classify(lanes, repo, results.flat()).outcome;

test("applies the single-runner policy to combined attempts", () => {
  assert.equal(outcome(attempt("minified-1")), "pass");
  assert.equal(outcome(attempt("minified-1", ["a1"]), attempt("minified-2")), "flake");
  const red = [attempt("minified-1", ["a1"]), attempt("minified-2", ["a1"])];
  assert.equal(outcome(...red, attempt("baseline")), "regression");
  assert.equal(outcome(...red, attempt("baseline", ["a1"])), "rot");
});

test("counts a failure in any lane against the whole attempt", () => {
  const red = [attempt("minified-1", ["a1"]), attempt("minified-2", ["b1"])];
  assert.equal(outcome(...red, attempt("baseline")), "regression");
  assert.equal(outcome(...red, attempt("baseline", ["a2"])), "rot");
});

test("ignores attempts that were not needed", () => {
  assert.equal(outcome(attempt("minified-1"), attempt("minified-2", ["a1"])), "pass");
});

test("rejects missing attempts, lanes and suites", () => {
  assert.equal(outcome(), "invalid");
  assert.equal(outcome(attempt("minified-1").slice(1)), "invalid");
  assert.equal(outcome(attempt("minified-1", ["a1"])), "invalid");
  const red = [attempt("minified-1", ["a1"]), attempt("minified-2", ["a1"])];
  assert.equal(outcome(...red), "invalid");
  assert.equal(outcome(...red, attempt("baseline").slice(1)), "invalid");
  const noSuite = attempt("minified-1");
  delete noSuite[0].suites.a2;
  assert.equal(outcome(noSuite), "invalid");
  assert.equal(outcome(attempt("minified-1"), attempt("minified-1")), "invalid");
});

test("rejects results for another pin", () => {
  const stale = attempt("minified-1");
  stale[0].sha = "old";
  assert.equal(outcome(stale), "invalid");
});

test("checks test-file totals", () => {
  const short = attempt("minified-1");
  short[0].suites.a1.reported = 2;
  assert.equal(outcome(short), "invalid");

  const empty = attempt("minified-1");
  empty[0].suites.a1 = { passed: true, planned: 0, reported: 0 };
  assert.equal(outcome(empty), "invalid");

  // A crash without a report is a failed run, so it still gets its retry.
  const crashed = attempt("minified-1", ["a1"]);
  crashed[0].suites.a1.reported = null;
  assert.equal(outcome(crashed, attempt("minified-2")), "flake");

  const fewer = attempt("minified-2");
  fewer[1].suites.b1 = { passed: true, planned: 2, reported: 2 };
  assert.equal(outcome(attempt("minified-1", ["a1"]), fewer), "invalid");
});

test("reruns the suites when a workflow rerun repeats only the verdict", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-lanes-"));
  t.after(() => fs.rmSync(tmp, { recursive: true }));
  const config = path.join(tmp, "config.json");
  const output = path.join(tmp, "output");
  const target = path.join(tmp, "target");
  const resultsDir = path.join(tmp, "results");
  fs.mkdirSync(target);
  fs.mkdirSync(resultsDir);
  // Fails on minified sources only while the transient problem lasts.
  const command = 'test "$TRANSIENT" != 1 || grep -qx clean source';
  fs.writeFileSync(config, JSON.stringify([{ ...repo, lanes, test: command }]));
  fs.writeFileSync(path.join(target, "source"), "clean\n");
  const git = (...args: string[]) =>
    assert.equal(spawnSync("git", ["-C", target, ...args]).status, 0);
  git("init", "-q");
  git("add", "source");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
  const results = [
    attempt("minified-1", ["a1"]),
    attempt("minified-2", ["a1"]),
    attempt("baseline"),
  ].flat();
  results.forEach((r, i) => fs.writeFileSync(path.join(resultsDir, `${i}.json`), JSON.stringify(r)));

  /** What the `Test Runtime (solid)` job does: the verdict, then `test` if asked. */
  const job = (runAttempt: number, transient: number) => {
    fs.writeFileSync(output, "");
    fs.writeFileSync(path.join(target, "source"), "minified\n");
    const env = {
      ...process.env,
      GITHUB_RUN_ATTEMPT: String(runAttempt),
      GITHUB_OUTPUT: output,
      TRANSIENT: String(transient),
    };
    const harness = (...args: string[]) =>
      spawnSync(process.execPath, ["scripts/runtime-test.ts", ...args, config], { env }).status;
    const verdict = harness("verdict", repo.name, resultsDir);
    const rerun = fs.readFileSync(output, "utf8").includes("rerun=true");
    return { rerun, status: rerun ? harness("test", repo.name, target) : verdict };
  };
  assert.deepEqual(job(1, 0), { rerun: false, status: 1 });
  assert.deepEqual(job(2, 1), { rerun: true, status: 1 });
  assert.deepEqual(job(2, 0), { rerun: true, status: 0 });
});

test("uses lane results when the workflow rerun produced any", () => {
  const results = attempt("minified-1");
  assert.equal(isStale(results, 1), false);
  assert.equal(isStale(results, 2), true);
  results[0].runAttempt = 2;
  assert.equal(isStale(results, 2), false);
  assert.equal(isStale(results, 3), true);
});
