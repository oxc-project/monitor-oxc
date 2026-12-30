# Monitor Oxc

### Transformer

* Parse + transform idempotency test
* transform and override all `j|tsx?` files
* run `./src/main.test.mjs`

### Codegen

* Parse + codegen idempotency test
* codegen and override all js files
* run `./src/main.test.mjs`

### Mangler

* Parse + mangle idempotency test
* mangle and override all js files
* run `./src/main.test.mjs`

### Compressor

* Parse + compress idempotency test
* compress and override all js files
* run `./src/main.test.mjs`

### Minifier idempotency

Run `cargo run --release -- idempotency` to check the 11 combinations of two or
more stages across the npm JavaScript corpus. Add `--filter <path-substring>` to
narrow the input. Stages run in order from DCE through compression, mangling
and whitespace removal. Each combination starts with the original source.

The command compares the first and second outputs byte for byte without writing
to `node_modules` or executing packages. It reports the first difference per
file (`-` for pass one, `+` for pass two) and exits unsuccessfully after checking
all combinations if any failed. CI reports the counts in the job summary and
leaves these failures non-blocking while known differences are investigated.

### Isolated Declarations

* Test against vue

### Runtime Correctness

* clone pinned popular repos ([runtime-repos.json](./runtime-repos.json))
* minify their sources in place (transform + compress + mangle + whitespace)
* run each repo's own test suite against the minified sources
* a failure with a green unminified baseline = real minifier/transformer bug

### Runtime Bundles

* minify production mega-bundles already in node_modules ([bundle-tools.json](./bundle-tools.json): tsc, prettier, sass, rollup, vite, vue-compiler-sfc, jiti, terser, webpack, vitest, jest-core, jest-runtime, jest-circus, babel-standalone, babel-parser, babel-core)
* run each tool on fixed fixtures before and after minification
* byte-diff the outputs — differential by construction, so no pins or baselines needed

### Minify Size

* only for oxc PRs that change `crates/oxc_minifier`, `oxc_mangler`, `oxc_codegen` or `oxc_ecmascript` (the `Minify Size Gate` job checks the PR's diff against its merge-base)
* build monitor-oxc twice, against the PR head and its merge-base, and run `monitor-oxc size --out <file>.tsv` with each: one full minify (compress + mangle + whitespace) of every JS file in `node_modules`, writing input, output, gzip (-9) and brotli (quality 5) bytes, plus how many peephole passes the compressor's fixed-point loop ran and how many `CompressOptions::dce()` ran, per file without touching the files
* `scripts/size-compare.ts` diffs the two TSVs: raw, gzip and brotli totals, top files and packages each way, `*.min.js` reported separately, and files that minified on base but fail on head; file and package names link to their source on [npmx.dev](https://npmx.dev)
* it also compares compressor pass counts and, separately, DCE pass counts, since a PR can save passes while the output stays byte-identical: files needing fewer or more passes, the total, and the total weighted by input size (each pass walks the whole AST, so a pass saved on a large bundle counts for more); the full report lists the files whose compressor or DCE pass count changed most and how many files need each pass count. Older TSVs without a `dce_passes` column still compare sizes and compressor passes
* files and packages with unchanged raw size but different gzip or brotli sizes appear in a separate group, ranked by the larger absolute compressed byte change
* for the top 20 files in each group (smaller, larger, compression-only), `monitor-oxc size-emit` writes readable outputs from both binaries (compressor output pretty-printed and unmangled, then the full minify output); the full report inlines diffs of the top 5 per group and links the full diffs (`minify-size-diffs` artifact)
* the oxc PR gets a single `## Minify Size` comment with the summary (totals and new failures), updated in place on later runs; it links the run, whose summary page holds the full report (top files and packages, output diffs)
* output is deterministic, so every byte of difference comes from the PR

### Uglify Corpus

* run UglifyJS's `test/compress` cases ([uglify-corpus.json](./uglify-corpus.json) pins the corpus)
* execute each tiny case before and after minification in a vm sandbox
* diff the output — failures are pre-minimized compressor-semantics repros

## Top 3000 npm packages from [npm-high-impact](https://github.com/wooorm/npm-high-impact)

(check out our [package.json](https://github.com/oxc-project/monitor-oxc/blob/main/package.json) 😆)

For all js / ts files in `node_modules`, apply idempotency test. 

Read more about our [test infrastrucutre](https://oxc.rs/docs/learn/architecture/test.html)

## Development

```
rm -rf node_modules && pnpm i
cargo run --release
```

### TypeScript scripts

Use the Node version in `.node-version` to run `generate.ts` and `scripts/*.ts` directly.
Run `pnpm typecheck` to check types and ensure Node can strip all TypeScript syntax.
The generated import tests in `src/` stay in JavaScript.

### Generate packages

```bash
pnpm run generate
```

# [Sponsored By](https://oxc.rs/sponsor)

<p align="center">
  <a href="https://oxc.rs/sponsor">
    <img src="https://raw.githubusercontent.com/oxc-project/sponsors/main/sponsors.svg" alt="Our sponsors" />
  </a>
</p>
