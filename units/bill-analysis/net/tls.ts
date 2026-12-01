import "server-only";
import tls from "node:tls";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/** The oldest TLS version any bill-analysis client accepts (NFR7.6). */
export const TLS_MIN_VERSION = "TLSv1.2" as const;

/**
 * The TLS policy every store client and any paid-reader client must use (security-design.md
 * section 14; NFR7.6): TLS 1.2 or later, certificates verified, and plain connections refused.
 * Returns the options to pass to the client, or `VALIDATION_FAILED` for a URL that is not TLS.
 */
export function tlsClientOptions(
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
  return ok({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 443,
    servername:
      parsed.hostname === "localhost" || /^[\d.]+$/.test(parsed.hostname)
        ? undefined
        : parsed.hostname,
    minVersion: TLS_MIN_VERSION,
    rejectUnauthorized: true,
    ...extra,
  });
}

/**
 * Opens a TLS connection under the policy and resolves once the handshake completes; any
 * handshake below TLS 1.2 or with an unverified certificate is `SERVICE_UNAVAILABLE`.
 */
export function connectTls(
  url: string,
  extra: Pick<tls.ConnectionOptions, "ca"> = {},
  timeoutMs = 10_000,
): Promise<Result<tls.TLSSocket>> {
  const options = tlsClientOptions(url, extra);
  if (!options.ok) return Promise.resolve(options);
  return new Promise((resolve) => {
    const socket = tls.connect(options.value);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(fail("SERVICE_UNAVAILABLE", "TLS connection timed out"));
    }, timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const protocol = socket.getProtocol();
      if (protocol !== "TLSv1.2" && protocol !== "TLSv1.3") {
        socket.destroy();
        resolve(fail("SERVICE_UNAVAILABLE", "TLS version below the minimum"));
        return;
      }
      resolve(ok(socket));
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(fail("SERVICE_UNAVAILABLE", "TLS connection refused by the policy"));
    });
  });
}
