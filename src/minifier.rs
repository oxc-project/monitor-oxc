use std::{
    fs,
    path::Path,
    process::{Command, ExitCode},
};

use oxc::{minifier::CompressOptions, span::SourceType};

use crate::{Case, Driver, Source};

pub struct MinifierRunner;

impl Case for MinifierRunner {
    fn name(&self) -> &'static str {
        "Minifier"
    }

    fn run_test(&self, source: &Source) -> bool {
        source.is_js_only()
    }

    fn driver(&self) -> Driver {
        Driver {
            compress: Some(CompressOptions::default()),
            mangle: true,
            remove_whitespace: true,
            ..Driver::default()
        }
    }
}

pub fn test_combinations() -> ExitCode {
    let mut status = ExitCode::SUCCESS;
    for filename in ["fixtures/minifier/counter.cjs", "fixtures/minifier/iterator.mjs"] {
        match check_fixture(Path::new(filename)) {
            Ok(()) => println!("{filename}: all 8 combinations passed"),
            Err(error) => {
                eprintln!("{filename}: {error}");
                status = ExitCode::FAILURE;
            }
        }
    }
    status
}

fn check_fixture(path: &Path) -> Result<(), String> {
    let source = fs::read_to_string(path).map_err(|err| err.to_string())?;
    let source_type = SourceType::from_path(path).map_err(|err| err.to_string())?;
    let expected = execute(&source, source_type).map_err(|err| format!("original: {err}"))?;
    if expected.is_empty() {
        return Err("original fixture produced no output".into());
    }

    for compress in [false, true] {
        for mangle in [false, true] {
            for remove_whitespace in [false, true] {
                let case =
                    format!("compress={compress}, mangle={mangle}, whitespace={remove_whitespace}");
                let mut driver = Driver {
                    compress: compress.then(CompressOptions::default),
                    mangle,
                    remove_whitespace,
                    ..Driver::default()
                };
                let code = driver
                    .run(path, &source, source_type)
                    .map_err(|errors| format!("{case}: {errors:?}"))?;
                let actual =
                    execute(&code, source_type).map_err(|err| format!("{case}: {err}\n{code}"))?;
                if actual != expected {
                    return Err(format!("{case}: expected {expected:?}, got {actual:?}\n{code}"));
                }
            }
        }
    }
    Ok(())
}

fn execute(source: &str, source_type: SourceType) -> Result<String, String> {
    let mode = if source_type.is_module() { "module" } else { "commonjs" };
    let output = Command::new("node")
        .args(["--input-type", mode, "--eval", source])
        .output()
        .map_err(|err| format!("failed to start Node.js: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "Node.js {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    String::from_utf8(output.stdout).map_err(|err| err.to_string())
}
