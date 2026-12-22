use std::{panic::catch_unwind, process::ExitCode};

use oxc::minifier::CompressOptions;
use rayon::prelude::*;

use crate::{Driver, NodeModulesRunner, Source};

#[derive(Debug, PartialEq)]
enum Stage {
    Dce,
    Compress,
    Mangle,
    Whitespace,
}

use Stage::{Compress, Dce, Mangle, Whitespace};

// Codegen and the four single-stage cases already have their own CI jobs.
const COMBINATIONS: &[&[Stage]] = &[
    &[Dce, Compress],
    &[Dce, Mangle],
    &[Dce, Whitespace],
    &[Compress, Mangle],
    &[Compress, Whitespace],
    &[Mangle, Whitespace],
    &[Dce, Compress, Mangle],
    &[Dce, Compress, Whitespace],
    &[Dce, Mangle, Whitespace],
    &[Compress, Mangle, Whitespace],
    &[Dce, Compress, Mangle, Whitespace],
];

fn driver(stages: &[Stage]) -> Driver {
    Driver {
        dce: stages.contains(&Dce),
        compress: stages.contains(&Compress).then(CompressOptions::default),
        mangle: stages.contains(&Mangle),
        remove_whitespace: stages.contains(&Whitespace),
        ..Driver::default()
    }
}

// A line diff of a minified bundle can print megabytes for a one-byte change.
fn first_difference(first: &str, second: &str) -> String {
    fn excerpt(text: &str, byte: usize) -> &str {
        let start = text.floor_char_boundary(byte.saturating_sub(60));
        let end = text.ceil_char_boundary(byte + 100);
        &text[start..end]
    }
    let byte = first.bytes().zip(second.bytes()).take_while(|(a, b)| a == b).count();
    format!(
        "First difference at byte {byte}\n- {:?}\n+ {:?}",
        excerpt(first, byte),
        excerpt(second, byte)
    )
}

fn check(source: &Source, stages: &[Stage]) -> Result<(), String> {
    let pass = |number, input: &str| {
        driver(stages)
            .run(&source.path, input, source.source_type)
            .map_err(|errors| format!("Pass {number}: {}", errors[0].message))
    };
    let first = pass(1, &source.source_text)?;
    let second = pass(2, &first)?;
    if first != second {
        return Err(first_difference(&first, &second));
    }
    Ok(())
}

/// Check every combination against the original sources without running package code.
pub fn run(runner: &NodeModulesRunner) -> ExitCode {
    let mut files = runner.files.iter().filter(|source| source.is_js_only()).collect::<Vec<_>>();
    if files.is_empty() {
        eprintln!("No JavaScript files matched.");
        return ExitCode::FAILURE;
    }
    files.sort_unstable_by_key(|source| &source.path);
    let mut failed = false;
    for &stages in COMBINATIONS {
        let failures = files
            .par_iter()
            .filter_map(|source| {
                let result = catch_unwind(|| check(source, stages))
                    .unwrap_or_else(|_| Err("Compiler panic".to_string()));
                result.err().map(|message| (&source.path, message))
            })
            .collect::<Vec<_>>();
        for (path, message) in &failures {
            println!("{stages:?} {}\n{message}", path.display());
        }
        println!("Summary {stages:?} — {} of {} failed", failures.len(), files.len());
        failed |= !failures.is_empty();
    }
    if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}

#[cfg(test)]
mod tests {
    use std::{collections::HashSet, path::Path};

    use oxc::span::SourceType;

    use super::*;

    #[test]
    fn covers_every_combination_of_two_or_more_stages_once() {
        let mut seen = HashSet::new();
        for stages in COMBINATIONS {
            let d = driver(stages);
            let flags = [d.dce, d.compress.is_some(), d.mangle, d.remove_whitespace];
            assert!(flags.iter().filter(|&&enabled| enabled).count() >= 2);
            assert!(seen.insert(flags));
        }
        assert_eq!(seen.len(), 11);
    }

    #[test]
    fn compares_the_two_outputs_even_when_the_first_changes_the_source() {
        let source = Source {
            path: "fixture.mjs".into(),
            source_type: SourceType::mjs(),
            source_text: "export   const   answer = 42;".into(),
        };
        for stages in COMBINATIONS {
            check(&source, stages).unwrap();
        }
    }

    #[test]
    fn dce_runs_before_the_other_stages() {
        let input =
            "export function f(longParameter) { const unused = 1; return longParameter + true; }";
        let print = |stages: &[Stage]| {
            driver(stages).run(Path::new("f.mjs"), input, SourceType::mjs()).unwrap()
        };
        let dce = print(&[Dce, Mangle, Whitespace]);
        assert!(!dce.contains("unused"));
        assert!(!dce.contains("longParameter"));
        assert!(!dce.contains('\n'));
        assert!(dce.contains("true"));
        let compressed = print(&[Dce, Compress, Mangle, Whitespace]);
        assert!(!compressed.contains("true"));
    }

    #[test]
    fn difference_handles_eof_and_multibyte_characters() {
        assert_eq!(first_difference("a", "ab"), "First difference at byte 1\n- \"a\"\n+ \"ab\"");
        let prefix = "🌱".repeat(100);
        let diff = first_difference(&format!("{prefix}é"), &format!("{prefix}è"));
        assert!(diff.starts_with("First difference at byte 401\n"));
        assert!(diff.contains('é') && diff.contains('è'));
        assert!(diff.len() < prefix.len());
    }
}
