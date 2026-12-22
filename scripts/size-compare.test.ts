import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "scripts", "size-compare.ts");
type RowOptions = {
  passes: number;
  dcePasses?: number | null;
  detail?: string;
};

const row = ({ passes, dcePasses, detail = "" }: RowOptions): string =>
  [
    "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/index.js",
    "100",
    "OK",
    "90",
    "80",
    "70",
    String(passes),
    ...(dcePasses === undefined ? [] : [dcePasses === null ? "-" : String(dcePasses)]),
    detail,
  ].join("\t");

function compare(baseRows: string[], headRows: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-size-compare-"));
  try {
    const base = path.join(dir, "base.tsv");
    const head = path.join(dir, "head.tsv");
    const full = path.join(dir, "report.md");
    fs.writeFileSync(base, `${baseRows.join("\n")}\n`);
    fs.writeFileSync(head, `${headRows.join("\n")}\n`);
    const summary = execFileSync(
      process.execPath,
      [script, "--base", base, "--head", head, "--full", full],
      { cwd: root, encoding: "utf8" },
    );
    return { summary, full: fs.readFileSync(full, "utf8") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("reports exact compressor and DCE pass deltas", () => {
  const report = compare([row({ passes: 4, dcePasses: 5 })], [row({ passes: 2, dcePasses: 3 })]);
  for (const output of [report.summary, report.full]) {
    assert.match(output, /\| compressor passes \| DCE passes \|/);
    assert.match(
      output,
      /\| normal \|.*\| -2 \(-50\.000%\)<br><sub>1 fewer, 0 more<\/sub> \| -2 \(-40\.000%\)<br><sub>1 fewer, 0 more<\/sub> \|/,
    );
    assert.match(output, /\*\*Compressor passes:\*\* 4 → 2 \(-50\.000% weighted by input size\)\./);
    assert.match(output, /\*\*DCE passes:\*\* 5 → 3 \(-40\.000% weighted by input size\)\./);
  }
});

test("does not treat the old eight-column TSV detail as a DCE count", () => {
  const report = compare([row({ passes: 4, detail: "old artifact" })], [row({ passes: 2, detail: "new artifact" })]);
  assert.match(report.full, /\| normal \|.*\| - \|\n/);
  assert.doesNotMatch(report.full, /DCE passes:/);
  assert.doesNotMatch(report.full, /DCE did not finish/);
});

test("reports a missing DCE count without changing minify status", () => {
  const report = compare([row({ passes: 2, dcePasses: 2 })], [row({ passes: 2, dcePasses: null, detail: "DCE unavailable" })]);
  assert.match(report.full, /DCE did not finish/);
  assert.match(report.full, /DCE unavailable/);
});
