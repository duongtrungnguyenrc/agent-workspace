export default async function* report(events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (data.nesting !== 0) continue;
    if (type === "test:pass") {
      cases.push({ id: data.name, outcome: data.skip || data.todo ? "skipped" : "passed" });
    } else if (type === "test:fail") {
      const error = data.details.error.cause;
      const assertionFailed = error?.code === "ERR_ASSERTION";
      const assertionId = assertionFailed ? error.message.split("\n", 1)[0] : "";
      cases.push({
        id: data.name,
        outcome: "failed",
        failure: assertionFailed ? "assertion" : "runner",
        ...(/^[a-zA-Z0-9_-]+$/.test(assertionId) && { assertionId }),
      });
    }
  }
  yield JSON.stringify({ cases });
}
