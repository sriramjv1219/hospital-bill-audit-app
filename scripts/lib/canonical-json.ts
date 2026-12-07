/**
 * Canonical JSON (accuracy-runner security-design.md sections 5.2 and 9; NFR6.1): every object's
 * keys in sorted order at every level, two-space indents and one closing newline, so the same value
 * always gives the same bytes. Used by the synthetic test-set generator and by the accuracy runner's
 * result file, run log and detailed report. `undefined` object values are left out, as
 * `JSON.stringify` does.
 */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** The canonical JSON as UTF-8 bytes. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = sortKeys(v);
  }
  return out;
}
