import { readFile } from "node:fs/promises";
import { z } from "zod";
import { Sha256Hex, VersionLabel } from "@/units/accuracy-runner/runner/model/common";

/*
 * `/app/build-info.json` (accuracy-runner plan Steps 9 and 14; NFR7.6, NFR16.1): written when the
 * image is built, it holds the image's commit, the check-logic digest and the synthetic generator
 * version built into it. The runner takes the digest and the generator version from here, and
 * refuses to run when the file is missing or does not match its strict schema.
 */

/** Where the build information is in the image, under the read-only `/app` (NFR9.1). */
export const BUILD_INFO_PATH = "/app/build-info.json";

/** The strict shape of `build-info.json`: the commit, the check-logic digest and the generator version (NFR9.1). */
export const BuildInfo = z.strictObject({
  schemaVersion: z.literal(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  checkLogicDigest: Sha256Hex,
  generatorVersion: VersionLabel,
});
/** The checked build information (NFR9.1). */
export type BuildInfo = z.output<typeof BuildInfo>;

/** Reads and checks the build information; `undefined` when it is missing or malformed. */
export async function readBuildInfo(
  file: string = BUILD_INFO_PATH,
): Promise<BuildInfo | undefined> {
  try {
    const parsed = BuildInfo.safeParse(JSON.parse(await readFile(file, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
