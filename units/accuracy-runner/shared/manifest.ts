import { createHash } from "node:crypto";
import { z } from "zod";
import { failingPath } from "./schemaPath";

/**
 * The manifest of the current test bills (security-design.md sections 2.2, 3 and 5.4; NFR7.3,
 * NFR16.2). One module, shared by the launcher (pruning) and the runner (which bills run), so the
 * two can never disagree about what a valid manifest is. Strict: an unknown field or version is
 * refused at every level.
 */

/** The manifest versions this code reads. */
export const MANIFEST_SCHEMA_VERSION = 1;

/** The file name of the manifest at the top of the test-set folder. */
export const MANIFEST_FILE = "manifest.json";

/** The folder, under the test-set folder, that holds one folder per bill. */
export const BILLS_DIR = "bills";

/** A test-bill ID: `tbl_` and 22 URL-safe characters (contracts BR3.1). */
export const TestBillIdPattern = /^tbl_[A-Za-z0-9_-]{22}$/;

/** The notice every synthetic manifest carries. */
export const SYNTHETIC_NOTICE = "SYNTHETIC - NOT REAL DATA - made up for software tests";

/** The manifest's shape: the listed test-bill IDs, sorted and each once. */
export const Manifest = z
  .strictObject({
    schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
    notice: z.literal(SYNTHETIC_NOTICE),
    testBillIds: z.array(z.string().regex(TestBillIdPattern)).max(100_000),
  })
  .superRefine((manifest, ctx) => {
    const ids = manifest.testBillIds;
    for (let i = 1; i < ids.length; i += 1) {
      if (ids[i - 1] >= ids[i]) {
        ctx.addIssue({
          code: "custom",
          path: ["testBillIds", i],
          message: "test-bill IDs are sorted and listed once",
        });
        return;
      }
    }
  });

/** A parsed manifest. */
export type Manifest = z.output<typeof Manifest>;

/** The outcome of reading a manifest: the manifest, or the failing field's path only. */
export type ManifestRead =
  | { readonly ok: true; readonly manifest: Manifest; readonly sha256: string }
  | { readonly ok: false; readonly reason: "bad-manifest"; readonly path: string };

/**
 * Reads manifest bytes strictly (NFR7.3). Anything that is not UTF-8 JSON matching the schema is
 * `bad-manifest` with the failing field's path; the content is never echoed.
 */
export function readManifest(bytes: Uint8Array): ManifestRead {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, reason: "bad-manifest", path: "(file)" };
  }
  const parsed = Manifest.safeParse(raw);
  if (!parsed.success)
    return { ok: false, reason: "bad-manifest", path: failingPath(parsed.error) };
  return {
    ok: true,
    manifest: parsed.data,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
