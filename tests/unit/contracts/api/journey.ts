// The skeleton journey driven through the real app/api route modules.
import * as billStageRoute from "@/app/api/case/bill-stage/route";
import * as consentRoute from "@/app/api/consent/route";
import * as declarationRoute from "@/app/api/declaration/route";
import * as sessionRoute from "@/app/api/session/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as completeRoute from "@/app/api/uploads/[fileId]/complete/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { call, cookieFrom, jsonOf, sha256 } from "./helpers";
import { TEXT_VERSIONS } from "@/text/catalogue";

const CONSENT_VERSIONS = {
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
} as const;

/** Starts a session through `POST /api/session` and returns its cookie value. */
export async function startSession(): Promise<string> {
  const response = await call(sessionRoute.POST, "POST", "/session");
  const cookie = cookieFrom(response);
  if (response.status !== 201 || !cookie) throw new Error(`session start ${response.status}`);
  return cookie;
}

/** Records the notice and processing consent. */
export async function giveConsent(cookie: string): Promise<void> {
  const response = await call(consentRoute.POST, "POST", "/consent", {
    cookie,
    json: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
  });
  if (response.status !== 204) throw new Error(`consent ${response.status}`);
}

/** Declares that the user is the patient and may share. */
export async function declare(cookie: string): Promise<void> {
  const response = await call(declarationRoute.POST, "POST", "/declaration", {
    cookie,
    json: { relationship: "self", authorisedToShare: true },
  });
  if (response.status !== 204) throw new Error(`declaration ${response.status}`);
}

/** A session with both gates passed. */
export async function openSession(): Promise<string> {
  const cookie = await startSession();
  await giveConsent(cookie);
  await declare(cookie);
  return cookie;
}

/**
 * Answers "When are you checking?", which document-intake asks before any file (BR1.4). The
 * journey sets it before uploading since document-intake became the container's default
 * (code-generation Step 50).
 */
export async function setBillStage(cookie: string): Promise<void> {
  const response = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
    cookie,
    json: { billStage: "at-discharge" },
  });
  if (response.status !== 204) throw new Error(`bill stage ${response.status}`);
}

/** Announces a file; returns the response. */
export function announce(cookie: string, sizeBytes: number, digest = "0".repeat(64)) {
  return call(uploadsRoute.POST, "POST", "/uploads", {
    cookie,
    json: {
      fileName: "bill.pdf",
      sizeBytes,
      sha256: digest,
      mediaType: "application/pdf",
      groupingKey: "g1",
    },
  });
}

/** Sends one chunk at `offset`. */
export function sendChunk(cookie: string, fileId: string, offset: number, bytes: Uint8Array) {
  return call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
    cookie,
    params: { fileId },
    bytes,
    headers: { "Upload-Offset": String(offset) },
  });
}

/** Asks how many bytes the server has. */
export function receivedOffset(cookie: string, fileId: string) {
  return call(uploadFileRoute.HEAD, "HEAD", `/uploads/${fileId}`, {
    cookie,
    params: { fileId },
  });
}

/** Completes a file. */
export function complete(cookie: string, fileId: string) {
  return call(completeRoute.POST, "POST", `/uploads/${fileId}/complete`, {
    cookie,
    params: { fileId },
  });
}

/** Announces, sends in 4 MiB chunks and completes one file; returns its ID. */
export async function uploadFile(cookie: string, bytes: Uint8Array): Promise<string> {
  await setBillStage(cookie);
  const announced = await announce(cookie, bytes.byteLength, sha256(bytes));
  if (announced.status !== 201) throw new Error(`announce ${announced.status}`);
  const fileId = String((await jsonOf(announced)).fileId);
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const sent = await sendChunk(
      cookie,
      fileId,
      offset,
      bytes.subarray(offset, offset + CHUNK_SIZE),
    );
    if (sent.status !== 204) throw new Error(`chunk ${sent.status}`);
  }
  const done = await complete(cookie, fileId);
  if (done.status !== 200) throw new Error(`complete ${done.status}`);
  return fileId;
}
