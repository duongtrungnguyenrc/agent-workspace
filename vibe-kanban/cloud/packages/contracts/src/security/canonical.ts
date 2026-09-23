/**
 * Canonical JSON.
 *
 * A signature only means something if both peers hash the same bytes. Two structurally identical objects can
 * serialize differently — key order, absent versus undefined, `-0` — so before signing or verifying, every
 * envelope passes through here: keys sorted, `undefined` dropped, no incidental whitespace.
 */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

const canonicalize = (value: unknown): CanonicalValue => {
  if (value === null) {
    return null;
  }

  if (Array.isArray(value)) {
    // `undefined` inside an array has no canonical form, so it becomes an explicit null rather than vanishing
    // and shifting every later index.
    return value.map((entry) => (entry === undefined ? null : canonicalize(entry)));
  }

  switch (typeof value) {
    case 'boolean':
    case 'string':
      return value;
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError('canonical JSON cannot represent a non-finite number');
      }
      // Collapse -0 so two runs that differ only in the sign of zero still sign identically.
      return value === 0 ? 0 : value;
    case 'object': {
      const source = value as Record<string, unknown>;
      const result: Record<string, CanonicalValue> = {};

      for (const key of Object.keys(source).sort()) {
        const entry = source[key];
        if (entry !== undefined) {
          result[key] = canonicalize(entry);
        }
      }

      return result;
    }
    default:
      throw new TypeError(`canonical JSON cannot represent ${typeof value}`);
  }
};

export const canonicalJson = (value: unknown): string => JSON.stringify(canonicalize(value));

/** The exact bytes a command signature covers: the envelope with its own signature field removed. */
export const commandSigningPayload = (command: Record<string, unknown>): string => {
  const { signature: _signature, ...rest } = command;

  return canonicalJson(rest);
};
