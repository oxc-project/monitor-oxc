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
    diagnostics::{Diagnostics, OxcDiagnostic, Severity},
    mangler::MangleOptions,
    minifier::{CompressOptions, Compressor},
    parser::{ParseOptions, Parser, ParserReturn},
    semantic::Scoping,
    span::SourceType,
    transformer::TransformOptions,
};

use crate::Diagnostic;

#[allow(clippy::struct_excessive_bools)]
#[derive(Default, Clone)]
pub struct Driver {
    // options
    pub transform: Option<TransformOptions>,
    pub compress: Option<CompressOptions>,
    pub dce: bool,
    pub mangle: bool,
    pub mangle_options: Option<MangleOptions>,
    pub remove_whitespace: bool,
    pub codegen: Option<CodegenOptions>,
    pub ignore_target_warnings: bool,
    // states
    pub printed: String,
    pub path: PathBuf,
    pub errors: Vec<OxcDiagnostic>,
    /// Peephole passes the compressor ran on the last file, or `None` when
    /// it did not run. Set from `compress`, which only gets `&self`.
    pub passes: Cell<Option<u8>>,
}

impl CompilerInterface for Driver {
    fn handle_errors(&mut self, errors: Diagnostics) {
        let errors = errors
            .into_iter()
            // Target suites intentionally feed modern syntax to old targets.
            // These features cannot be lowered; Oxc warns and preserves them.
            .filter(|d| {
                !(self.ignore_target_warnings
                    && d.severity == Severity::Warning
                    && matches!(d.message.as_ref(),
                        "Big integer literals are not available in the configured target environment."
                        | "Arbitrary module namespace identifier names are not available in the configured target environment."
                        | "Top-level await is not available in the configured target environment."))
            })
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
        self.compress.clone()
    }

    fn compress<'a>(
        &self,
        allocator: &'a Allocator,
        program: &mut Program<'a>,
        scoping: Scoping,
        options: CompressOptions,
    ) {
        let iterations = Compressor::new(allocator).build_with_scoping(program, scoping, options);
        // The count is of passes after the first: the compressor always runs
        // one, then loops while the last pass asks for another.
        self.passes.set(Some(iterations.saturating_add(1)));
    }

    fn mangle_options(&self) -> Option<MangleOptions> {
        if let Some(options) = &self.mangle_options {
            return Some(options.clone());
        }
        self.mangle.then(|| MangleOptions {
            // Keep `exports` / `module` wrapper bindings so Node's cjs-module-lexer
            // still detects named exports of mangled CommonJS / UMD packages
            // (`import { queue } from "async"`). See oxc-project/oxc#24041.
            reserved: ["exports", "module"].into_iter().map(Into::into).collect(),
            ..MangleOptions::default()
        })
    }

    fn codegen_options(&self) -> Option<CodegenOptions> {
        if let Some(options) = &self.codegen {
            return Some(options.clone());
        }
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
        if self.dce {
            return Ok(Self::dce(source_text, source_type));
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

    pub fn dce(source_text: &str, source_type: SourceType) -> String {
        let allocator = Allocator::default();
        let mut ret = Parser::new(&allocator, source_text, source_type).parse();
        let program = &mut ret.program;
        Compressor::new(&allocator).dead_code_elimination(program, CompressOptions::dce());
        Codegen::new().build(program).code
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use oxc::{minifier::CompressOptions, span::SourceType};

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
}
