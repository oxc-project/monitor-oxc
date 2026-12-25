use oxc::{
    allocator::Allocator,
    diagnostics::OxcDiagnostic,
    parser::{ParseOptions, Parser},
    span::SourceType,
};
use oxc_formatter::JsFormatOptions;

use crate::{Case, Diagnostic, Driver, NodeModulesRunner, Source};

pub(crate) fn format_source(
    source_text: &str,
    source_type: SourceType,
) -> Result<String, OxcDiagnostic> {
    let allocator = Allocator::new();
    // Use the parser and AST formatter APIs shared by Oxc revisions on either
    // side of the `format` API change. Match `oxc_formatter::parse_for_format`.
    let source_type =
        if source_type.is_javascript() { source_type.with_jsx(true) } else { source_type };
    let options = ParseOptions {
        parse_regular_expression: false,
        allow_return_outside_function: true,
        allow_v8_intrinsics: true,
        preserve_parens: false,
        // The code removal check uses semantic analysis, which needs identifier hashes.
        enable_ident_hashes: true,
        ..ParseOptions::default()
    };
    let parsed = Parser::new(&allocator, source_text, source_type).with_options(options).parse();
    if let Some(error) = parsed.diagnostics.into_iter().next() {
        return Err(error);
    }
    let formatted =
        oxc_formatter::format_program(&allocator, &parsed.program, JsFormatOptions::default());
    Ok(formatted.print().unwrap().into_code())
}

pub struct FormatterRunner;

impl Case for FormatterRunner {
    fn name(&self) -> &'static str {
        "Formatter"
    }

    fn enable_runtime_test(&self) -> bool {
        false
    }

    fn driver(&self) -> Driver {
        unreachable!()
    }

    fn idempotency_test(&self, source: &Source) -> Result<String, Vec<Diagnostic>> {
        let Source { path, source_type, source_text } = source;

        let source_text2 = match format_source(source_text, *source_type) {
            Ok(formatted) => formatted,
            Err(error) => {
                // oxc does not support Flow syntax, so Flow files can't be
                // formatted. Skip them instead of reporting a failure (the
                // transformer driver filters the same diagnostic).
                if error.message.starts_with("Flow is not supported") {
                    return Ok(source_text.clone());
                }
                return Err(vec![Diagnostic {
                    case: self.name(),
                    path: path.clone(),
                    message: format!("Parse error in original source: {error:?}"),
                }]);
            }
        };

        let source_text3 = match format_source(&source_text2, *source_type) {
            Ok(formatted) => formatted,
            Err(error) => {
                return Err(vec![Diagnostic {
                    case: self.name(),
                    path: path.clone(),
                    message: format!("Parse error after formatting: {error:?}"),
                }]);
            }
        };

        if source_text2 != source_text3 {
            return Err(vec![Diagnostic {
                case: self.name(),
                path: path.clone(),
                message: format!(
                    "idempotency diff (`+` pass-1, `-` pass-2):\n{}",
                    NodeModulesRunner::get_diff(&source_text2, &source_text3, false)
                ),
            }]);
        }

        Ok(source_text3)
    }
}
