import "server-only";
import os from "node:os";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/**
 * The build profiles (BR10.6): stand-ins may be wired in `test`, `skeleton` and `reader-test`,
 * never in `launch`. `reader-test` (change note CN-10) runs the skeleton's stand-ins with the
 * self-hosted reader in the reader test environment, on synthetic bills only.
 */
export const BUILD_PROFILES = ["test", "skeleton", "reader-test", "launch"] as const;
/** A build profile; stand-ins may be wired in every profile but `launch` (BR10.6). */
export type BuildProfile = (typeof BUILD_PROFILES)[number];

/**
 * The adapter names allowed behind the bill-reader adapter, per profile (BR9.4, NFR19.1).
 * The recorded-output-only rule holds for `test` and `skeleton`, the code-test tier
 * (NFR Requirements R-10). The `reader-test` list is the approved-reader list's entries for the
 * reader-test tier (CN-10); a test keeps the two equal.
 */
export const ADAPTER_ALLOW_LIST: Readonly<Record<BuildProfile, readonly string[]>> = Object.freeze({
  test: Object.freeze(["recorded-output"]),
  skeleton: Object.freeze(["recorded-output"]),
  "reader-test": Object.freeze(["pdfjs-text", "tesseract-js", "paddleocr"]),
  // No reading service has passed the data-processor check yet (OQ8).
  launch: Object.freeze([]),
});

/**
 * True when `adapterName` may be wired in `profile`. An adapter that combines readers names
 * them joined by `+` (for example `pdfjs-text+tesseract-js`); every one must be on the list.
 */
export function isAdapterAllowed(profile: BuildProfile, adapterName: string): boolean {
  const parts = adapterName.split("+");
  return parts.every((part) => part.length > 0 && ADAPTER_ALLOW_LIST[profile].includes(part));
}

/** Environment variables read here; nothing in them is secret. */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

/**
 * The build profile from `APP_BUILD_PROFILE`. An unknown value is refused. When unset it
 * is `test` under Jest, refused in production (it must be stated there), and `skeleton`
 * otherwise, which is the only profile that runs in local development.
 */
export function readBuildProfile(env: ConfigEnv = process.env): Result<BuildProfile> {
  const raw = env.APP_BUILD_PROFILE;
  if (raw === undefined || raw === "") {
    if (env.NODE_ENV === "test") return ok("test");
    if (env.NODE_ENV === "production") {
      return fail("VALIDATION_FAILED", "APP_BUILD_PROFILE must be set in production");
    }
    return ok("skeleton");
  }
  if ((BUILD_PROFILES as readonly string[]).includes(raw)) return ok(raw as BuildProfile);
  return fail("VALIDATION_FAILED", "APP_BUILD_PROFILE is not a known profile");
}

/**
 * Our own site's origin from `SITE_ORIGIN`, used by the Origin check (D-CD8). It must be
 * an http or https origin with no path. When unset it is refused in production and is the
 * local development server's origin otherwise.
 */
export function readSiteOrigin(env: ConfigEnv = process.env): Result<string> {
  const raw = env.SITE_ORIGIN;
  if (raw === undefined || raw === "") {
    if (env.NODE_ENV === "production") {
      return fail("VALIDATION_FAILED", "SITE_ORIGIN must be set in production");
    }
    return ok("http://localhost:3000");
  }
  try {
    const url = new URL(raw);
    const isHttp = url.protocol === "http:" || url.protocol === "https:";
    const isBare = url.pathname === "/" && !url.search && !url.hash && !url.username;
    if (isHttp && isBare && !raw.endsWith("/")) return ok(url.origin);
  } catch {
    // fall through to the refusal below
  }
  return fail("VALIDATION_FAILED", "SITE_ORIGIN is not a bare http or https origin");
}

/** The root folder for per-session temporary folders: `SKELETON_TMP_DIR` or the system's. */
export function readTmpRoot(env: ConfigEnv = process.env): string {
  const raw = env.SKELETON_TMP_DIR;
  return raw && raw.length > 0 ? path.resolve(raw) : os.tmpdir();
}

/** Everything the server reads from its environment. */
export interface RuntimeConfig {
  readonly profile: BuildProfile;
  readonly siteOrigin: string;
  readonly tmpRoot: string;
  /** The closed beta is off in every skeleton profile; no sink is wired (BR7.3). */
  readonly betaEnabled: false;
}

/** Reads and checks the whole runtime configuration. */
export function readRuntimeConfig(env: ConfigEnv = process.env): Result<RuntimeConfig> {
  const profile = readBuildProfile(env);
  if (!profile.ok) return profile;
  const siteOrigin = readSiteOrigin(env);
  if (!siteOrigin.ok) return siteOrigin;
  return ok({
    profile: profile.value,
    siteOrigin: siteOrigin.value,
    tmpRoot: readTmpRoot(env),
    betaEnabled: false,
  });
}
