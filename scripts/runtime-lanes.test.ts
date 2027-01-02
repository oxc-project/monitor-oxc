import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, type Attempt, type LaneResult, type Lanes } from "./runtime-lanes.ts";

const lanes: Lanes = { a: { a1: "", a2: "" }, b: { b1: "" } };
const repo = { name: "solid", sha: "abc" };

/** Results of every lane for one attempt, where the suites in `failed` failed. */
function attempt(name: Attempt, failed: string[] = []): LaneResult[] {
  return Object.entries(lanes).map(([lane, suites]) => ({
    ...repo,
    attempt: name,
    lane,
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
