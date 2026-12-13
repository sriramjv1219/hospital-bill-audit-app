import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/** The longest failing path a refusal names. */
const MAX_PATH = 150;

/** A path segment as a refusal names it: a schema field name or an index, never other input text. */
const SAFE_SEGMENT = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

function pathOf(path: readonly PropertyKey[]): string {
  const text = path
    .map((p) =>
      typeof p === "number" ? `[${p}]` : `.${SAFE_SEGMENT.test(String(p)) ? String(p) : "?"}`,
    )
    .join("")
    .replace(/^\./, "");
  return (text || "(root)").slice(0, MAX_PATH);
}

/**
 * Reads a value against a strict schema the way every test-set input is read (security-design
 * section 3; NFR7.5): the version first, so an unknown `schemaVersion` anywhere is
 * `SCHEMA_VERSION_UNKNOWN`; then an unlisted field anywhere is `UNLISTED_FIELD`; any other failure is
 * `VALIDATION_FAILED`. The reason names the failing path only, never a value, so the input is never
 * echoed.
 */
export function parseStrict<S extends z.ZodType>(schema: S, raw: unknown): Result<z.output<S>> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return ok(parsed.data);
  const issues = parsed.error.issues;
  const version = issues.find((i) => i.path[i.path.length - 1] === "schemaVersion");
  if (version) return fail("SCHEMA_VERSION_UNKNOWN", `unknown version at ${pathOf(version.path)}`);
  const unlisted = issues.find((i) => i.code === "unrecognized_keys");
  if (unlisted) return fail("UNLISTED_FIELD", `unlisted field at ${pathOf(unlisted.path)}`);
  const first = issues[0];
  return fail("VALIDATION_FAILED", `input refused at ${pathOf(first?.path ?? [])}`);
}
