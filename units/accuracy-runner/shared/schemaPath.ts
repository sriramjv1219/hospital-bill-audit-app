import type { z } from "zod";

/**
 * The path of the first failing field of a schema error, such as `lines[3].amount` (security-design
 * section 8; NFR8.1). Only the path is ever logged: never the schema library's message and never the
 * failing value. Object keys that are not plain identifiers are replaced by `[key]`, so a key taken
 * from a file cannot carry text into a log.
 */
export function failingPath(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue || issue.path.length === 0) return "(root)";
  let out = "";
  for (const part of issue.path) {
    if (typeof part === "number") out += `[${part}]`;
    else if (typeof part === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(part)) {
      out += out === "" ? part : `.${part}`;
    } else out += "[key]";
  }
  return out;
}
