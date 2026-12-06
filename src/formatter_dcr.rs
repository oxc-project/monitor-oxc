use oxc::{allocator::Allocator, parser::Source as ParserSource};
use oxc_formatter::{JsFormatOptions, detect_code_removal};

use crate::{Case, Diagnostic, Driver, Source};

// Another `FormatterRunner` for detecting code removal.
//
// Detection api is enabled by the feature flag "detect_code_removal".
// While the main FormatterRunner also has this capability,
// there are currently many reported idempotency issues.
// Therefore, for clarity, we separate this test to focus only on detecting code removal.

pub struct FormatterDCRRunner;

impl Case for FormatterDCRRunner {
    fn name(&self) -> &'static str {
        "Formatter(DetectCodeRemoval)"
    }

    fn enable_runtime_test(&self) -> bool {
        false
    }

    fn driver(&self) -> Driver {
        unreachable!()
    }

    fn test(&self, source: &Source) -> Result<Option<String>, Vec<Diagnostic>> {
        let Source { path, source_type, source_text, .. } = source;

        let allocator = Allocator::new();
        let parser_source = ParserSource::from_str(source_text, *source_type, &allocator);
        let source_text2 = match oxc_formatter::format(parser_source, JsFormatOptions::default()) {
            Ok((formatted, _)) => formatted.print().unwrap().into_code(),
            // Skip files that fail to parse, already reported in `FormatterRunner`
            Err(_) => return Ok(None),
        };

        if let Some(diff) = detect_code_removal(source_text, &source_text2, *source_type) {
            return Err(vec![Diagnostic {
                case: self.name(),
                path: path.clone(),
                message: format!("Code removal detected:\n{diff}"),
            }]);
        }

        Ok(None)
    }
}
