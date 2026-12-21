import "server-only";
import type { BrowserErrorCode, ErrorCode, ErrorInfo } from "@/contracts/types/errors";
import {
  definitionFor,
  ERROR_REGISTRY,
  httpStatusFor,
  messageKeyFor,
  type FlowPoint,
} from "@/contracts/server/errors/registry";
import { log } from "@/contracts/server/log/logger";
import { hasText, TEXT } from "@/text/catalogue";

/** The body of every C1 and C2 error response: exactly these fields (NFR7.5). */
export interface ErrorBody {
  readonly code: BrowserErrorCode;
  readonly message: string;
  /** Present for `LIMIT_*` codes only: the limit that was hit. */
  readonly limit?: number;
  /** Present for `PASSWORD_WRONG` only: wrong attempts left (CN-DI2). */
  readonly attemptsLeft?: number;
  /** Present for `ALREADY_UPLOADED` only: the file already received (CN-DI2). */
  readonly fileId?: string;
}

/** An error response before it becomes an HTTP `Response`. */
export interface MappedError {
  readonly status: number;
  readonly body: ErrorBody;
}

/**
 * How the route layer follows the handling entry of a code with no browser code (BR1.7):
 * `CANCELLED` means the session has ended, so the caller gets `SESSION_INVALID`. The read
 * and store codes are handled inside the units (a failed page shows in progress; a dropped
 * consented record raises an alert) and never reach a route by design; if one does, the
 * unit broke its contract and the route answers `INTERNAL` and logs the code.
 */
const ROUTE_HANDLING: Partial<Record<ErrorCode, ErrorCode>> = {
  CANCELLED: "SESSION_INVALID",
};

/** The catalogue text for a code's message key, or the `INTERNAL` text (BR1.6, NFR13.1). */
export function catalogueMessage(code: ErrorCode): string {
  const key = messageKeyFor(code);
  return hasText(key) ? TEXT[key] : TEXT["error.internal"];
}

/**
 * Maps a unit's Failure to the browser response through the error registry (BR1.3, BR1.6,
 * BR1.7; functional-spec.md section 2): the registry's browser code, its status for the
 * point in the flow, and the catalogue text for the code's message key. `limit` is kept
 * only for `LIMIT_*` codes. The unit's reason is never part of the body (NFR7.5).
 */
export function mapFailure(error: ErrorInfo, point: FlowPoint = "default"): MappedError {
  let { code, definition } = definitionFor(error.code);
  if (!definition.browserCode) {
    const handledAs = ROUTE_HANDLING[code];
    if (!handledAs) log("route.unhandled-code", { code });
    code = handledAs ?? "INTERNAL";
    definition = ERROR_REGISTRY[code];
  }
  const browserCode = definition.browserCode ?? "INTERNAL";
  const status = httpStatusFor(definition, point) ?? 500;
  const message = catalogueMessage(code);
  const hasLimit = code.startsWith("LIMIT_") && typeof error.limit === "number";
  const body: ErrorBody = hasLimit
    ? { code: browserCode, message, limit: error.limit }
    : { code: browserCode, message };
  if (code === "PASSWORD_WRONG" && typeof error.attemptsLeft === "number") {
    return { status, body: { ...body, attemptsLeft: error.attemptsLeft } };
  }
  if (code === "ALREADY_UPLOADED" && typeof error.fileId === "string") {
    return { status, body: { ...body, fileId: error.fileId } };
  }
  return { status, body };
}
