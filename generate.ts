import fs from "node:fs";

import packageJson from "./package.json" with { type: "json" };
import { npmHighImpact } from "npm-high-impact";

const COUNT = 3000;

type ExpectedFailure =
  | { cases?: string[]; reason: string; message: string }
  | { cases: string[]; reason: string; skip: true };

const expectedFailures = new Map<string, ExpectedFailure>([
  [
    "buffer-equal-constant-time",
    {
      reason: "buffer-equal-constant-time@1.0.1 uses buffer.SlowBuffer, removed in Node.js 25+.",
      message: String.raw`Cannot read properties of undefined \(reading 'prototype'\)`,
    },
  ],
  [
    "jquery",
    {
      reason: "jQuery 4 requires a window with a document and throws on plain Node.js imports.",
      message: "jQuery requires a window with a document",
    },
  ],
  [
    "pure-rand",
    {
      reason: "pure-rand@8.x removed the `.` (main) entry from its exports map and only ships subpath imports.",
      message: 'No "exports" main defined',
    },
  ],
  [
    "@ardatan/relay-compiler",
    {
      reason: "@ardatan/relay-compiler@13.0.1 has a broken internal require path (./util/nullthrowsOSS from lib/runner/).",
      message: "Cannot find module './util/nullthrowsOSS'",
    },
  ],
  [
    "dotenv-expand",
    {
      // Only fails where `**` is lowered; other cases still import it normally.
      cases: ["Transformer"],
      reason: "dotenv-expand bundles BigInt code that computes `B ** BigInt(254)` at load time; lowering `**` to `Math.pow` (as Babel and esbuild also do) throws on BigInt. https://github.com/babel/babel/issues/17190, https://github.com/evanw/esbuild/issues/764",
      message: "Cannot convert a BigInt value to a number",
    },
  ],
  [
    "effect",
    {
      // Only Effect 4 hits this error. Requiring a rejection would break runs with Effect 3.
      cases: ["Transformer"],
      skip: true,
      reason: "Effect 4 evaluates BigInt powers in ByteSize.js at import time. Lowering ** to Math.pow throws on BigInt.",
    },
  ],
]);

// `cases` limits a skip or expected rejection to the listed `MONITOR_OXC_CASE` values.
// Without `cases`, the import must reject in every case.
function expectedFailureTest(name: string, failure: ExpectedFailure) {
  const { cases, reason } = failure;
  if ("skip" in failure) {
    return (
      `test("${name}", {\n` +
      `  skip: ${JSON.stringify(cases)}.includes(process.env.MONITOR_OXC_CASE) && ${JSON.stringify(reason)},\n` +
      `}, () => import("${name}").then(assert.ok));\n`
    );
  }
  const rejects = `await assert.rejects(import("${name}"), new RegExp(${JSON.stringify(failure.message)}));\n`;
  if (!cases) {
    return `// Expected failure ${name}: ${reason}\n` + `test("${name}", async () => {\n` + `  ${rejects}` + `});\n`;
  }
  return (
    `// Expected failure ${name} in ${cases.join(", ")}: ${reason}\n` +
    `test("${name}", async () => {\n` +
    `  if (${JSON.stringify(cases)}.includes(process.env.MONITOR_OXC_CASE)) {\n` +
    `    ${rejects}` +
    `  } else {\n` +
    `    assert.ok(await import("${name}"));\n` +
    `  }\n` +
    `});\n`
  );
}

const ignoreList = new Set([
  // CLIs don't work
  "npm", "yarn", "pnpm", "nx", "vitest", "turbo", "@anthropic-ai/claude-code",
  // NO ESM export
  "@babel/compat-data", "@babel/runtime", "@babel/runtime-corejs3", "@graphql-typed-document-node/core",
  "@jest/globals", "@octokit/openapi-types", "@rushstack/eslint-patch",
  "@testing-library/jest-dom", "assert", "babel-runtime", "constants-browserify", "csstype", "devtools-protocol",
  "es-iterator-helpers", "eslint-module-utils", "ext", "fbjs", "file-system-cache", "language-subtag-registry",
  "node-releases", "readdir-glob", "source-map-support", "spdx-exceptions", "spdx-license-ids",
  "@tokenizer/token", "css-color-names", "eslint-config-next", "extract-files", "jest-watch-typeahead",
  "limiter", "react-app-polyfill", "react-dev-utils", "react-error-overlay",
  "timers-ext", "unfetch", "bare-path", "bare-os", "bare-fs",
  "@noble/hashes", "chromium-bidi", "pg-cloudflare", "react-scripts", "sanitize.css", "vue-template-compiler", "@csstools/normalize.css",
  "@eslint/core", "pn", "dir-glob", "globby", "teeny-request",
  "@babel/helper-globals",
  // broken in node
  "bootstrap", "@vitest/expect", "wait-on", "react-devtools-core",
  "nice-napi", "@babel/cli", "webpack-subresource-integrity", "opencollective-postinstall",
  "react-dropzone",
  // types
  "type", "type-fest", "types-registry", "undici-types", "@octokit/types", "@schematics/angular",
  "@react-types/shared",
  // flow
  "ast-types-flow", "react-native",
  // not compatible with linux
  "fsevents",
  // breaks rolldown
  "eslint-plugin-import", "event-emitter", "d", "memoizee", "next", "nx",
  // not strict mode
  "js-beautify",
  // need transform to cjs
  "fast-json-patch",
  // Requires `node-gyp`
  "@datadog/pprof", "cpu-features",
  // has template files
  "@nestjs/schematics",
  // breaks node.js > v22.7.0
  "esm",
  // contains a global `var hasOwnProperty = Object.prototype.hasOwnProperty;` which got polluted from some where.
  "react-shallow-renderer",
  // pollutes protytype
  "pirates", "dd-trace", "harmony-reflect",
  // No versions available
  "contenthook",
  // broken
  "@sentry/cli-linux-x64",
  "@tailwindcss/oxide-linux-x64-gnu", "dunder-proto", "html-tags", "hyperdyperid",
  "math-intrinsics", "storybook", "victory-vendor", "@noble/curves", "canvas",
  "http-deceiver", "pdfjs-dist", "spdy"
]);

const ignorePrefixes = [
  "@types", "@tsconfig", "@tsconfig", "@next", "@esbuild", "@nrwl", "@rollup", "@mui", "workbox", "@react-native",
  "@swc", "esbuild-", "es6-", "es5-", "@nx", "@firebase", "@angular", "turbo-", "@storybook", "metro",
  "@img", "@parcel",
  "@smithy", "@aws-sdk", "@google-cloud",
  "@contenthook",
  "@modelcontextprotocol",
  "@tailwindcss/oxide-linux",
  "@unrs/resolver-binding-linux",
  "lightningcss-linux"
];

const vue = [
  "language-tools",
  "naive-ui",
  "nuxt",
  "pinia",
  // "primevue",
  "quasar",
  "radix-vue",
  "router",
  "test-utils",
  "vant",
  "@vitejs/plugin-vue",
  "vitepress",
  "vue-i18n",
  "unplugin-vue-macros",
  "vue-simple-compiler",
  "vuetify",
  "@vueuse/core",
];

const data = [
  ...new Set(
    npmHighImpact
      .filter((key) => !ignorePrefixes.some((p) => key.startsWith(p)))
      .filter((key) => !ignoreList.has(key))
      .slice(0, COUNT)
      .concat(vue),
  ),
].sort();

const testEntries = data.map((name) => ({
  name,
  expectedFailure: expectedFailures.get(name) ?? null,
}));

const devDependencies: Record<string, string> = {};
for (const name of data) {
  // Packages in `dependencies` are version-managed explicitly (e.g. prettier, the formatter oracle,
  // and TypeScript 6, whose compiler API is required by corpus packages);
  // don't shadow them with a corpus `latest` entry.
  if (name in packageJson.dependencies) continue;
  devDependencies[name] = "latest";
}

fs.writeFileSync("./package.json", JSON.stringify({ ...packageJson, devDependencies }, null, 2));

let dynamicTestFile = 'import test from "node:test"\nimport assert from "node:assert";\n';
testEntries.forEach(({ name, expectedFailure }) => {
  if (expectedFailure) {
    dynamicTestFile += expectedFailureTest(name, expectedFailure);
    return;
  }
  dynamicTestFile += `test("${name}", () => import("${name}").then(assert.ok));\n`;
});
fs.writeFileSync("./src/dynamic.test.mjs", dynamicTestFile);

let staticTestFile = 'import test from "node:test"\nimport assert from "node:assert";\n';
let staticIndex = 0;
testEntries.forEach(({ name, expectedFailure }) => {
  if (expectedFailure) {
    staticTestFile += expectedFailureTest(name, expectedFailure);
    staticIndex += 1;
    return;
  }
  staticTestFile += `import * as _${staticIndex} from "${name}";\n`;
  staticTestFile += `test("${name}", () => assert.ok(_${staticIndex}));\n`;
  staticIndex += 1;
});
fs.writeFileSync("./src/static.test.mjs", staticTestFile);
