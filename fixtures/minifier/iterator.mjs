const events = [];

export async function* entries() {
  try {
    yield {
      get value() {
        events.push("get");
        return undefined;
      },
    };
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
