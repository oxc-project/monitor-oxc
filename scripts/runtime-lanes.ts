// Combines the results of test lanes that ran on separate runners into one
// verdict per attempt. See `runtime-test.ts` for the policy.

/** Lane name -> suite name -> Vitest command. */
export type Lanes = Record<string, Record<string, string>>;

export const ATTEMPTS = ["minified-1", "minified-2", "baseline"] as const;
export type Attempt = (typeof ATTEMPTS)[number];

export interface SuiteResult {
  passed: boolean;
  /** Test files Vitest selected before the run. */
  planned: number;
  /** Test files in the run's report, or null when it crashed without one. */
  reported: number | null;
}

export interface LaneResult {
  name: string;
  sha: string;
  attempt: Attempt;
  lane: string;
  /** GitHub's run attempt that produced this result. */
  runAttempt: number;
  suites: Record<string, SuiteResult>;
}

export interface Verdict {
  outcome: "pass" | "flake" | "regression" | "rot" | "invalid";
  message: string;
}

/**
 * Whether a rerun of the workflow left every lane alone. "Re-run failed jobs"
 * skips the green lanes, so after a failed verdict it repeats only the verdict.
 */
export function isStale(results: LaneResult[], runAttempt: number): boolean {
  return runAttempt > 1 && !results.some((r) => r.runAttempt >= runAttempt);
}

/** Why a suite's file totals can't be trusted, or null when they can. */
export function totalsProblem(suite: SuiteResult): string | null {
  if (!(suite.planned > 0)) return "no test files were planned";
  // A failed run may have crashed before its report. It counts as failed
  // either way. A green run has no such excuse for missing files.
  if (suite.passed && suite.reported !== suite.planned) {
    return `passed with ${suite.reported ?? "no"} of ${suite.planned} planned test files`;
  }
  return null;
}

/** The failed suites of one complete attempt. Throws when it is incomplete. */
function failedSuites(
  attempt: Attempt,
  lanes: Lanes,
  repo: { name: string; sha: string },
  results: LaneResult[],
  planned: Map<string, number>,
): string[] {
  const failed: string[] = [];
  for (const [lane, suites] of Object.entries(lanes)) {
    const matches = results.filter((r) => r.attempt === attempt && r.lane === lane);
    if (matches.length !== 1) {
      throw new Error(`${attempt}: expected 1 result for lane ${lane}, found ${matches.length}`);
    }
    const [result] = matches;
    if (result.name !== repo.name || result.sha !== repo.sha) {
      throw new Error(`${attempt}: lane ${lane} tested ${result.name}@${result.sha}`);
    }
    for (const suite of Object.keys(suites)) {
      const suiteResult = result.suites[suite];
      if (!suiteResult) throw new Error(`${attempt}: no result for suite ${suite}`);
      const problem = totalsProblem(suiteResult);
      if (problem) throw new Error(`${attempt}: suite ${suite} ${problem}`);
      // Minification never touches test files, so every attempt plans the same.
      const expected = planned.get(suite) ?? suiteResult.planned;
      if (suiteResult.planned !== expected) {
        throw new Error(
          `${attempt}: suite ${suite} planned ${suiteResult.planned} test files, earlier ${expected}`,
        );
      }
      planned.set(suite, expected);
      if (!suiteResult.passed) failed.push(suite);
    }
  }
  return failed;
}

/**
 * Apply the single-runner policy to whole attempts: an attempt is green only
 * when every lane is, and each later attempt must cover every lane again.
 */
export function classify(
  lanes: Lanes,
  repo: { name: string; sha: string },
  results: LaneResult[],
): Verdict {
  const planned = new Map<string, number>();
  const failures = (attempt: Attempt) => failedSuites(attempt, lanes, repo, results, planned);
  try {
    const first = failures("minified-1");
    if (first.length === 0) return { outcome: "pass", message: "Minified suites passed." };
    const second = failures("minified-2");
    if (second.length === 0) {
      return { outcome: "flake", message: `Passed on rerun; first run failed: ${first.join(", ")}.` };
    }
    const baseline = failures("baseline");
    if (baseline.length === 0) {
      return {
        outcome: "regression",
        message: `Baseline passes but the minified suites fail (${second.join(", ")}): minifier/transformer bug (${repo.name}).`,
      };
    }
    return {
      outcome: "rot",
      message: `Baseline suites failed for ${repo.name} (${baseline.join(", ")}) — upstream flake or environment rot, not an oxc bug.`,
    };
  } catch (error) {
    return { outcome: "invalid", message: (error as Error).message };
  }
}
