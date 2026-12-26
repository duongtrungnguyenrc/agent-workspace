import { fail } from "../../../cli/errors.mjs";

export function boundedAgentContext(value, requested, minimum, optional) {
  if (requested === undefined) return value;
  const budget = Number(requested);
  if (!Number.isSafeInteger(budget) || budget < minimum || budget > 32768) {
    fail(`Context budget must be between ${minimum} and 32768 bytes`);
  }
  const bytes = () => Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes() <= budget) return value;
  value.omissions ??= [];
  for (const [name, record, field] of optional) {
    if (!Object.hasOwn(record, field)) continue;
    delete record[field];
    value.omissions.push(name);
    if (bytes() <= budget) return value;
  }
  fail("Context budget is too small for required execution and provenance fields");
}
