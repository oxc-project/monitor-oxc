use std::{
    cell::Cell,
    mem,
    ops::ControlFlow,
    path::{Path, PathBuf},
};

use oxc::{
    CompilerInterface,
    allocator::Allocator,
    ast::ast::Program,
    codegen::{Codegen, CodegenOptions, CodegenReturn, CommentOptions},
    diagnostics::{Diagnostics, OxcDiagnostic},
    mangler::MangleOptions,
    minifier::{CompressOptions, Compressor},
    parser::{ParseOptions, Parser, ParserReturn},
    semantic::Scoping,
    span::SourceType,
    transformer::TransformOptions,
};

use crate::Diagnostic;

#[allow(clippy::struct_excessive_bools)]
#[derive(Default)]
pub struct Driver {
    // options
    pub transform: Option<TransformOptions>,
    pub compress: Option<CompressOptions>,
    pub dce: bool,
    pub mangle: bool,
    pub remove_whitespace: bool,
    // states
    pub printed: String,
    pub path: PathBuf,
    pub errors: Vec<OxcDiagnostic>,
    /// Peephole passes the compressor ran on the last file, or `None` when
    /// it did not run. Set from `compress` and from `dce`, which only get
    /// `&self`.
    pub passes: Cell<Option<u8>>,
}

impl CompilerInterface for Driver {
    fn handle_errors(&mut self, errors: Diagnostics) {
        let errors = errors
            .into_iter()
            .filter(|d| !d.message.starts_with("Flow is not supported"))
            // ignore `import lib = require(...);` syntax errors for transforms
            .filter(|d| {
                !d.message
                    .contains("add @babel/plugin-transform-modules-commonjs to your Babel config")
            })
            .filter(|d| d.message != "The keyword 'await' is reserved");
        self.errors.extend(errors);
    }

    fn after_parse(&mut self, parser_return: &mut ParserReturn) -> ControlFlow<()> {
        parser_return.diagnostics = mem::take(&mut parser_return.diagnostics)
            .into_iter()
            .filter(|e| {
                e.message
                    != "`await` is only allowed within async functions and at the top levels of modules"
            })
            .collect();
        ControlFlow::Continue(())
    }

    fn after_codegen(&mut self, ret: CodegenReturn) {
        self.printed = ret.code;
    }

    fn parse_options(&self) -> ParseOptions {
        ParseOptions {
            parse_regular_expression: true,
            allow_return_outside_function: true,
            ..ParseOptions::default()
        }
    }

    fn transform_options(&self) -> Option<&TransformOptions> {
        self.transform.as_ref()
    }

    fn compress_options(&self) -> Option<CompressOptions> {
        self.compress.clone().or_else(|| self.dce.then(CompressOptions::dce))
    }

    fn compress<'a>(
        &self,
        allocator: &'a Allocator,
        program: &mut Program<'a>,
        scoping: Scoping,
        options: CompressOptions,
    ) {
        let compressor = Compressor::new(allocator);
        if self.dce {
            compressor.dead_code_elimination_with_scoping(program, scoping, CompressOptions::dce());
            if self.compress.is_some() {
                // DCE changed the AST. Rebuild scoping before full compression.
                Compressor::new(allocator).build(program, options);
            }
            return;
        }
        let iterations = compressor.build_with_scoping(program, scoping, options);
        // The count is of passes after the first: the compressor always runs
        // one, then loops while the last pass asks for another.
        self.passes.set(Some(iterations.saturating_add(1)));
    }

    fn mangle_options(&self) -> Option<MangleOptions> {
        self.mangle.then(|| MangleOptions {
            // Keep `exports` / `module` wrapper bindings so Node's cjs-module-lexer
            // still detects named exports of mangled CommonJS / UMD packages
            // (`import { queue } from "async"`). See oxc-project/oxc#24041.
            reserved: ["exports", "module"].into_iter().map(Into::into).collect(),
            ..MangleOptions::default()
        })
    }

    fn codegen_options(&self) -> Option<CodegenOptions> {
        Some(CodegenOptions {
            minify: self.remove_whitespace,
            comments: if self.compress.is_some() {
                CommentOptions { annotation: true, ..CommentOptions::disabled() }
            } else {
                CommentOptions::default()
            },
            source_map_path: self.compress.is_none().then(|| self.path.clone()),
            ..CodegenOptions::default()
        })
    }
}

impl Driver {
    pub fn run(
        &mut self,
        source_path: &Path,
        source_text: &str,
        source_type: SourceType,
    ) -> Result<String, Vec<Diagnostic>> {
        // Keep the standalone DCE path for the DCE suite and size measurements.
        if self.dce && self.compress.is_none() && !self.mangle && !self.remove_whitespace {
            self.passes.set(None);
            return Ok(self.dce(source_text, source_type));
        }
        self.path = source_path.to_path_buf();
        self.passes.set(None);
        let mut source_type = source_type;
        if source_path.extension().unwrap() == "js" {
            source_type = source_type.with_jsx(source_type.is_javascript()).with_unambiguous(true);
        }
        self.compile(source_text, source_type, source_path);
        if self.errors.is_empty() {
            Ok(mem::take(&mut self.printed))
        } else {
            let errors = mem::take(&mut self.errors)
                .into_iter()
                .map(|error| error.with_source_code(source_text.to_string()))
                .map(|error| Diagnostic {
                    case: "Error",
                    path: source_path.to_path_buf(),
                    message: format!("{error:?}"),
                })
                .collect();
            Err(errors)
        }
    }

    pub fn dce(&self, source_text: &str, source_type: SourceType) -> String {
        let allocator = Allocator::default();
        let mut ret = Parser::new(&allocator, source_text, source_type).parse();
        let program = &mut ret.program;
        let iterations =
            Compressor::new(&allocator).dead_code_elimination(program, CompressOptions::dce());
        // Same convention as `compress`: the return value is passes after the
        // first, and the compressor always runs one.
        self.passes.set(Some(iterations.saturating_add(1)));
        Codegen::new().build(program).code
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use oxc::{
        allocator::Allocator,
        minifier::{CompressOptions, Compressor},
        parser::Parser,
        span::SourceType,
    };

    use super::Driver;

    #[test]
    fn compression_preserves_annotation_comments_only() {
        let mut driver = Driver {
            compress: Some(CompressOptions::default()),
            remove_whitespace: true,
            ..Driver::default()
        };
        let output = driver
            .run(
                Path::new("fixture.js"),
                "export const value = /* @__PURE__ */ Symbol('value'); /* ordinary */",
                SourceType::default(),
            )
            .unwrap();

        assert!(output.contains("@__PURE__"));
        assert!(!output.contains("ordinary"));
    }

    #[test]
    fn dce_records_exact_peephole_passes() {
        let cases = [
            "export const value = 2;",
            "const unused = 1; export const value = 2;",
            "export function f() { var ab = new ArrayBuffer(1); var dv = new DataView(ab); foo(dv); }",
        ];
        let mut driver = Driver { dce: true, ..Driver::default() };
        for source in cases {
            // Oxc revisions can change the number of iterations. Check that the
            // report includes the initial pass as well as every follow-up pass.
            let allocator = Allocator::default();
            let mut parsed = Parser::new(&allocator, source, SourceType::default()).parse();
            assert!(parsed.diagnostics.is_empty());
            let iterations = Compressor::new(&allocator)
                .dead_code_elimination(&mut parsed.program, CompressOptions::dce());
            let expected = 1 + iterations;
            driver.run(Path::new("fixture.js"), source, SourceType::default()).unwrap();
            assert_eq!(driver.passes.get(), Some(expected), "source: {source}");
        }
    }
}
