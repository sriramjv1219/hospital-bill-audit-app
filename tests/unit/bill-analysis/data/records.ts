// Builders of stored page readings for the data-layer tests. Synthetic values only.
import type { PageId, SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";

export const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.02 } };

export function session(): SessionId {
  return newId("SessionId");
}

/** A read page; `sealedWith` adds one sealed restricted value carrying that key ID. */
export function readRecord(
  sessionId: SessionId,
  options: { pageId?: PageId; sealedWith?: string; readAt?: string } = {},
): ExtractionRecord {
  const headerFields: ExtractionRecord["headerFields"] = [
    { field: "billNumber", text: "SYN-1", confidence: 0.9, position },
  ];
  if (options.sealedWith) {
    headerFields.push({
      field: "uhid",
      sealed: { keyId: options.sealedWith, nonce: "AAAAAAAAAAAAAAAA", ciphertext: "c2VhbGVk" },
      confidence: 0.9,
      position,
    });
  }
  return {
    schemaVersion: 1,
    extractionId: newId("ExtractionId"),
    sessionId,
    fileId: newId("FileId"),
    pageId: options.pageId ?? newId("PageId"),
    pageNumber: 1,
    documentType: "final-bill",
    state: "read",
    readerName: "recorded-output",
    readerVersion: "1",
    legibility: 0.9,
    headerFields,
    lineRows: [],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
    readAt: options.readAt ?? "2026-11-30T10:00:00Z",
  };
}
