// Helpers for the stand-in tests: a container per test with its own temporary folder,
// the synthetic fixtures, and the skeleton journey's steps.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { RuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { OWNER_DELETION_POLICY, type RetryPolicy } from "@/contracts/server/retry/policies";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { TEXT_VERSIONS } from "@/text/catalogue";
import {
  createContainer,
  type ContainerOverrides,
  type StandInContainer,
} from "@/contracts/standins/container";

export const REPO_ROOT = path.resolve(__dirname, "../../../..");
export const FIXTURES_DIR = path.join(REPO_ROOT, "tests/fixtures/synthetic");

/** The made-up readable bill and the made-up bill marked to fail reading. */
export async function readFixture(name: "skeleton-bill.pdf" | "skeleton-bill-fail.pdf") {
  return new Uint8Array(await readFile(path.join(FIXTURES_DIR, name)));
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The owner-deletion policy with the same retry count and tiny waits, for the session-privacy
 * stand-in's own tests (the container wires the real unit since session-privacy Step 25).
 */
export const FAST_OWNER_POLICY: RetryPolicy = {
  ...OWNER_DELETION_POLICY,
  backoffMs: [1, 1, 1, 1, 1],
};

export interface TestContainer {
  readonly c: StandInContainer;
  readonly root: string;
  /** Every file and folder left under this test's temporary root. */
  leftovers(): Promise<string[]>;
  cleanup(): Promise<void>;
}

/** A fresh container in the `test` profile with its own temporary root. */
export async function testContainer(overrides: ContainerOverrides = {}): Promise<TestContainer> {
  const root = await mkdtemp(path.join(os.tmpdir(), "hbc-standins-"));
  const config: RuntimeConfig = {
    profile: "test",
    siteOrigin: "http://localhost:3100",
    tmpRoot: root,
    betaEnabled: false,
  };
  // The real session-privacy unit at the test time scale (0.1), so its ending waits stay short.
  const c = createContainer(config, { sessionPrivacyTimeScale: 0.1, ...overrides });
  return {
    c,
    root,
    leftovers: async () => (await readdir(root, { recursive: true })).map(String),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** A session's state as the session store holds it: ENDED once its row is gone. */
export async function sessionStateOf(
  c: StandInContainer,
  sessionId: SessionId,
): Promise<"ACTIVE" | "ENDING" | "ENDED"> {
  const read = await c.sessionPrivacyUnit.store.readSession(sessionId);
  if (!read.ok) throw new Error(`session read failed: ${read.error.code}`);
  return read.value ? read.value.session.state : "ENDED";
}

/** Starts a session and passes both gates. */
export async function openSession(c: StandInContainer): Promise<SessionId> {
  const started = await c.sessionPrivacy.startSession();
  if (!started.ok) throw new Error("startSession failed");
  const sessionId = started.value.sessionId;
  await c.sessionPrivacy.recordConsent({
    sessionId,
    noticeShown: true,
    processingConsent: true,
    noticeVersion: TEXT_VERSIONS.notice,
    consentWordingVersion: TEXT_VERSIONS.consentWording,
  });
  await c.sessionPrivacy.recordDeclaration({
    sessionId,
    relationship: "self",
    authorisedToShare: true,
  });
  return sessionId;
}

/** Announces, sends in 4 MiB chunks and completes one file; returns its ID. */
export async function upload(
  c: StandInContainer,
  sessionId: SessionId,
  bytes: Uint8Array,
): Promise<FileId> {
  // document-intake asks the bill stage before any file (BR1.4; code-generation Step 50). The
  // stand-in's own tests use this too, and the stand-in leaves the bill stage NOT_IMPLEMENTED.
  const staged = await c.documentIntake.setBillStage({ sessionId, billStage: "at-discharge" });
  if (!staged.ok && staged.error.code !== "NOT_IMPLEMENTED") {
    throw new Error(`bill stage failed: ${staged.error.code}`);
  }
  const announced = await c.documentIntake.announceFile({
    sessionId,
    fileName: "bill.pdf",
    sizeBytes: bytes.byteLength,
    sha256: sha256(bytes),
    mediaType: "application/pdf",
    groupingKey: "g1",
  });
  if (!announced.ok) throw new Error(`announce failed: ${announced.error.code}`);
  const { fileId } = announced.value;
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    const sent = await c.documentIntake.appendChunk({ sessionId, fileId, offset, bytes: chunk });
    if (!sent.ok) throw new Error(`chunk failed: ${sent.error.code}`);
  }
  const done = await c.documentIntake.completeFile({ sessionId, fileId });
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

/** The session's report content as the stand-in `/report` asks for it (C11 `reportContent`, CN-19). */
export function reportOf(c: StandInContainer, sessionId: SessionId) {
  return c.findingsReport.reportContent({
    sessionId,
    audience: { patientDeceased: false },
    includeDisputePack: false,
  });
}

/** Starts processing and waits for the job to settle. */
export async function processAll(c: StandInContainer, sessionId: SessionId) {
  const started = await c.caseProcessing.startJob({ sessionId, from: "read" });
  if (!started.ok) throw new Error(`startJob failed: ${started.error.code}`);
  await c.caseProcessing.jobSettled(sessionId);
  return started.value.jobId;
}
