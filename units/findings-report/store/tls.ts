import "@/units/findings-report/boundary";
import tls from "node:tls";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The TLS policy of findings-report's store client (NFR7.3; security-design section 1; plan Q3):
 * the unit's own module, not an import from bill-analysis. The store client that uses it is built
 * once hosting is chosen; until then only this policy and its tests exist.
 */

/** The oldest TLS version the findings-report store client accepts (NFR7.3). */
export const TLS_MIN_VERSION = "TLSv1.2" as const;

/**
 * The client options for a store URL: TLS 1.2 or later, certificates verified, and plain
 * connections refused (`VALIDATION_FAILED` for a URL that is not TLS).
 */
export function storeTlsOptions(
  url: string,
  extra: Pick<tls.ConnectionOptions, "ca"> = {},
): Result<tls.ConnectionOptions> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail("VALIDATION_FAILED", "not a URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "tls:") {
    return fail("VALIDATION_FAILED", "plain connections are refused (TLS 1.2 or later only)");
  }
  const isAddress = parsed.hostname === "localhost" || /^[\d.]+$/.test(parsed.hostname);
  return ok({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 443,
    ...(isAddress ? {} : { servername: parsed.hostname }),
    minVersion: TLS_MIN_VERSION,
    rejectUnauthorized: true,
    ...extra,
  });
}

/**
 * Opens a TLS connection under the policy; resolves once the handshake completes. A handshake
 * below TLS 1.2, an unverified certificate or a timeout is `STORE_UNAVAILABLE`.
 */
export function connectStoreTls(
  url: string,
  extra: Pick<tls.ConnectionOptions, "ca"> = {},
  timeoutMs = 5_000,
): Promise<Result<tls.TLSSocket>> {
  const options = storeTlsOptions(url, extra);
  if (!options.ok) return Promise.resolve(options);
  return new Promise((resolve) => {
    const socket = tls.connect(options.value);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(fail("STORE_UNAVAILABLE", "TLS connection timed out"));
    }, timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const protocol = socket.getProtocol();
      if (protocol !== "TLSv1.2" && protocol !== "TLSv1.3") {
        socket.destroy();
        resolve(fail("STORE_UNAVAILABLE", "TLS version below the minimum"));
        return;
      }
      resolve(ok(socket));
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(fail("STORE_UNAVAILABLE", "TLS connection refused by the policy"));
    });
  });
}
