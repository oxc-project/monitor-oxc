// Differential runtime harness for `runtime-repos.json` entries.
//
// Usage: node scripts/runtime-test.ts <install|baseline|test> <name> <dir> [config]
//        node scripts/runtime-test.ts lane <name> <dir> <lane> <attempt> <results-dir>
//        node scripts/runtime-test.ts verdict <name> <results-dir> [config]
//
//   install  — run the repo's install command.
//   baseline — run the repo's test suite once (untouched sources).
//   test     — classify a minified run:
//                minified green                -> exit 0
//                red once, green on rerun      -> exit 0 (flake)
//                red twice, baseline green     -> exit 1 (oxc bug)
//                red twice, baseline red       -> exit 0 + ::warning:: (rot)
//   lane     — run every suite of one of the repo's `lanes` once and write the
//              result to <results-dir>. Exits 0 even when a suite fails: one
//              lane can't classify a failure. Exits 1 when there is no result.
//   verdict  — apply the `test` policy to the lane results of all attempts
//              (minified-1, minified-2, baseline), each combined across lanes.
//              Missing or incomplete results exit 1. When a workflow rerun
//              produced no new lane result, it classifies nothing, sets the
//              step output `rerun=true` and exits 0: the job must run `test`.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ATTEMPTS,
  classify,
  isStale,
  totalsProblem,
  type Attempt,
  type LaneResult,
  type Lanes,
  type SuiteResult,
} from "./runtime-lanes.ts";

const args = process.argv.slice(2);
const [mode, name, dir] = args;

function usage(): never {
  console.error(
    `usage: node scripts/runtime-test.ts <install|baseline|test> <name> <dir> [config]
       node scripts/runtime-test.ts lane <name> <dir> <lane> <${ATTEMPTS.join("|")}> <results-dir>
       node scripts/runtime-test.ts verdict <name> <results-dir> [config]`,
  );
  process.exit(2);
}

const argCounts: Record<string, number[]> = {
  install: [3, 4],
  baseline: [3, 4],
  test: [3, 4],
  lane: [6],
  verdict: [3, 4],
};
if (!argCounts[mode]?.includes(args.length)) usage();
const configPath = (mode !== "lane" && args[3]) || "runtime-repos.json";

interface RuntimeRepo {
  name: string;
  sha: string;
  install: string;
  /** The whole suite as one command. Repos with `lanes` don't have it. */
  test?: string;
  lanes?: Lanes;
  /** Package directory -> the upstream `test` script that `lanes` replaces. */
  testScripts?: Record<string, string>;
}

const repos: RuntimeRepo[] = JSON.parse(fs.readFileSync(configPath, "utf8"));
const repo = repos.find((r) => r.name === name);
if (!repo) {
  console.error(`no repo named \`${name}\` in ${configPath}`);
  process.exit(2);
}

// Pin `@oxc-project/runtime` to the version resolved in monitor-oxc's own
// committed lockfile (kept fresh by renovate), so install commands don't
// float on the registry's `latest` tag: a publish between the weekly bump
// run and a later CI run would otherwise change this oracle's inputs.
const runtimeVersion = fs
  .readFileSync("pnpm-lock.yaml", "utf8")
  .match(/'@oxc-project\/runtime':\s*\n\s*specifier:[^\n]*\n\s*version:\s*(\S+)/)?.[1];
if (!runtimeVersion) {
  console.error("could not resolve @oxc-project/runtime from pnpm-lock.yaml");
  process.exit(2);
}

function run(command: string) {
  console.log(`$ ${command}`);
  const { status } = spawnSync(command, {
    cwd: dir,
    shell: true,
    stdio: "inherit",
    env: {
      ...process.env,
      // Lets install/test commands reference committed fixtures (e.g.
      // "$MONITOR_ROOT/fixtures/runtime/...") regardless of where the clone is.
      MONITOR_ROOT: process.cwd(),
      OXC_RUNTIME_VERSION: runtimeVersion,
    },
  });
  return status === 0;
}

/** Run one Vitest suite, checking its report against the files it planned. */
function runSuite(suite: string, command: string): SuiteResult {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-suite-"));
  const plan = path.join(tmp, "plan.json");
  const report = path.join(tmp, "report.json");
  if (!/ run( |$)/.test(command)) throw new Error(`${suite}: not a \`vitest run\` command`);
  if (!run(`${command.replace(/ run(?= |$)/, " list")} --filesOnly --json="${plan}"`)) {
    throw new Error(`${suite}: could not list test files`);
  }
  const planned = JSON.parse(fs.readFileSync(plan, "utf8")).length;
  // Naming a reporter drops Vitest's defaults, so name those too.
  const reporters = ["default", ...(process.env.GITHUB_ACTIONS ? ["github-actions"] : []), "json"];
  const passed = run(
    `${command} ${reporters.map((r) => `--reporter=${r}`).join(" ")} --outputFile.json="${report}"`,
  );
  const reported = fs.existsSync(report)
    ? JSON.parse(fs.readFileSync(report, "utf8")).testResults.length
    : null;
  fs.rmSync(tmp, { recursive: true });
  const result = { passed, planned, reported };
  console.log(`${suite}: ${passed ? "passed" : "FAILED"}, ${reported ?? "no"}/${planned} test files`);
  const problem = totalsProblem(result);
  if (problem) throw new Error(`${suite}: ${problem}`);
  return result;
}

/** Run every suite of the lane, including those after a failed one. */
function runLane(lane: string): Record<string, SuiteResult> {
  for (const [pkg, expected] of Object.entries(repo!.testScripts ?? {})) {
    const manifest = fs.readFileSync(path.join(dir, pkg, "package.json"), "utf8");
    const actual = JSON.parse(manifest).scripts?.test;
    if (actual !== expected) {
      throw new Error(
        `${pkg} test script is now \`${actual}\`. Update \`lanes\` and \`testScripts\` in ${configPath}.`,
      );
    }
  }
  return Object.fromEntries(
    Object.entries(repo!.lanes![lane]).map(([suite, command]) => [suite, runSuite(suite, command)]),
  );
}

/** Run the whole suite on this machine. */
function runTests(): boolean {
  if (repo!.test) return run(repo!.test);
  return Object.keys(repo!.lanes!)
    .flatMap((lane) => Object.values(runLane(lane)))
    .every((suite) => suite.passed);
}

const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT ?? 1);

function setOutput(key: string, value: string) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

switch (mode) {
  case "install":
    process.exit(run(repo.install) ? 0 : 1);
  case "baseline":
    process.exit(runTests() ? 0 : 1);
  case "lane": {
    const [, , , lane, attempt, resultsDir] = args;
    if (!repo.lanes?.[lane] || !ATTEMPTS.includes(attempt as Attempt)) usage();
    const suites = runLane(lane);
    const result: LaneResult = {
      name,
      sha: repo.sha,
      attempt: attempt as Attempt,
      lane,
      runAttempt,
      suites,
    };
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(
      path.join(resultsDir, `${attempt}-${lane}.json`),
      JSON.stringify(result, null, 2),
    );
    // Lets the workflow start the next attempt when any lane failed.
    const outcome = Object.values(suites).every((s) => s.passed) ? "passed" : "failed";
    setOutput(lane, outcome);
    process.exit(0);
  }
  case "verdict": {
    if (!repo.lanes) usage();
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const results: LaneResult[] = files
      .filter((file) => file.endsWith(".json"))
      .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
    for (const { attempt, lane, suites } of results) {
      for (const [suite, s] of Object.entries(suites)) {
        console.log(
          `${attempt} ${lane}/${suite}: ${s.passed ? "passed" : "FAILED"}, ${s.reported ?? "no"}/${s.planned} test files`,
        );
      }
    }
    if (isStale(results, runAttempt)) {
      console.log("These results are from an earlier run attempt. Running every suite again here.");
      setOutput("rerun", "true");
      process.exit(0);
    }
    const { outcome, message } = classify(repo.lanes, repo, results);
    const failed = outcome === "regression" || outcome === "invalid";
    console.log(`${failed ? "::error::" : outcome === "rot" ? "::warning::" : ""}${message}`);
    process.exit(failed ? 1 : 0);
  }
  case "test": {
    if (runTests()) process.exit(0);
    console.log("Minified suite failed once; rerunning to rule out a flake.");
    if (runTests()) process.exit(0);
    console.log("Restoring original sources for the baseline run.");
    if (!run("git checkout -- .")) process.exit(2);
    if (runTests()) {
      console.log(
        `Baseline passes but the minified suite fails: minifier/transformer bug (${name}).`,
      );
      process.exit(1);
    }
    console.log(
      `::warning::Baseline suite failed for ${name} — upstream flake or environment rot, not an oxc bug.`,
    );
    process.exit(0);
  }
}
