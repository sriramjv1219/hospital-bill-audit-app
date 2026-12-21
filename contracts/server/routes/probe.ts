import "server-only";

/*
 * The probe-session declaration (document-intake code-generation Step 51; infrastructure-design
 * review R-06; reliability-design section 1). The external probe, run from outside the host every
 * 5 minutes, starts its session through `POST /api/probe/session` with this header carrying
 * DOCUMENT_INTAKE_PROBE_TOKEN from the secret store. The route answers NOT_FOUND without the token,
 * with a wrong one, or when no token is configured, so it cannot be told apart from an unknown
 * route. The header value is never logged and never echoed.
 */

/** The request header that carries the probe token (lower case, as the boundary reads it). */
export const PROBE_TOKEN_HEADER = "x-probe-token";

/** The token's form: 32 to 128 URL-safe characters, as document-intake's configuration checks. */
export const PROBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
