use oxc::minifier::CompressOptions;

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

#[cfg(test)]
mod tests {
    use std::{path::Path, process::Command};

    use oxc::span::SourceType;

    use super::{CompressOptions, Driver};

    fn execute(source: &str, source_type: SourceType, case: &str) -> String {
        let mode = if source_type.is_module() { "module" } else { "commonjs" };
        let output = Command::new("node")
            .args(["--input-type", mode, "--eval", source])
            .output()
            .expect("Node.js is required for minifier runtime tests");
        assert!(
            output.status.success(),
            "{case}: {}\n{source}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    }

    fn check_combinations(filename: &str, source: &str) {
        let path = Path::new(filename);
        let source_type = SourceType::from_path(path).unwrap();
        let expected = execute(source, source_type, filename);
        assert!(!expected.is_empty(), "{filename} must produce observable output");

        for compress in [false, true] {
            for mangle in [false, true] {
                for remove_whitespace in [false, true] {
                    let case = format!(
                        "{filename}: compress={compress}, mangle={mangle}, whitespace={remove_whitespace}"
                    );
                    let mut driver = Driver {
                        compress: compress.then(CompressOptions::default),
                        mangle,
                        remove_whitespace,
                        ..Driver::default()
                    };
                    let code = driver
                        .run(path, source, source_type)
                        .unwrap_or_else(|errors| panic!("{case}: {errors:?}"));
                    assert_eq!(execute(&code, source_type, &case), expected, "{case}\n{code}");
                }
            }
        }
    }

    #[test]
    fn commonjs_closures_and_receiver_binding() {
        check_combinations(
            "counter.cjs",
            r"
            module.exports = function makeCounter(initial) {
                let value = initial;
                return {
                    step: 2,
                    next(increment = this.step) {
                        const previous = value;
                        value += increment;
                        return () => [previous, value];
                    }
                };
            };
            const counter = module.exports(1);
            const first = counter.next?.();
            const second = counter.next(4);
            console.log(JSON.stringify([first(), second()]));
            ",
        );
    }

    #[test]
    fn module_destructuring_and_async_cleanup() {
        check_combinations(
            "iterator.mjs",
            r#"
            const events = [];
            export async function* entries() {
                try {
                    yield { get value() { events.push("get"); return undefined; } };
                    events.push("unreachable");
                } finally {
                    events.push("closed");
                }
            }
            try {
                for await (const { value = events.push("default") } of entries()) {
                    throw new RangeError(String(value));
                }
            } catch (error) {
                events.push(error.name, error.message);
            }
            console.log(JSON.stringify(events));
            "#,
        );
    }
}
