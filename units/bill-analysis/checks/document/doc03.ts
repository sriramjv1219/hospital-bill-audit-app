import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { CheckId, FileId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { ConsistencyIssueRecord } from "@/units/bill-analysis/model/billModel";
import type { RestrictedField } from "@/units/bill-analysis/model/reading";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import type { PageInBuild } from "@/units/bill-analysis/builder/pages";
import { genderOf } from "@/units/bill-analysis/builder/caseDetails";
import { openSealed } from "@/units/bill-analysis/vault/open";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";
import { checkIdOf } from "@/units/bill-analysis/checks/checkIds";

/*
 * The DOC-03 identity comparison (BR5.3, BR14.4; security-design.md section 3). This is one of the
 * two places allowed to open a sealed restricted value: the patient's name, printed age and UHID
 * are opened only here, compared after normalising, and dropped. Only the field names and the
 * file IDs of a difference leave this module, never a value (BR1.7, NFR8.3). The bill-model build
 * (W2 step 13) raises the identity-mismatch issues from it; the DOC-03 check itself is built with
 * the checks (Group 3).
 */

/** The identity fields compared across documents (BR5.3). */
export const IDENTITY_FIELDS = ["patientName", "patientAge", "patientGender", "uhid"] as const;
type IdentityField = (typeof IDENTITY_FIELDS)[number];

const HONORIFICS = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "shri",
  "sri",
  "smt",
  "kum",
  "master",
  "baby",
  "dr",
]);

/** A patient name normalised (BR5.3): no case, spaces, punctuation, honorifics or initials. */
export function normaliseName(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !HONORIFICS.has(w))
    .join("");
}

/** A UHID normalised (BR5.3): no spaces, hyphens or leading zeros, upper case. */
export function normaliseUhid(text: string): string {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/^0+/, "");
}

/** A printed age normalised to whole years, or a band marker for months and days. */
function normaliseAge(text: string): string | undefined {
  const match = /^(\d{1,3})\s*(y|yr|yrs|year|years|m|mo|month|months|d|day|days)?\b/i.exec(
    text.trim(),
  );
  if (!match) return undefined;
  const unit = (match[2] ?? "y").toLowerCase();
  return unit.startsWith("y") ? String(Number(match[1])) : `<1:${Number(match[1])}${unit[0]}`;
}

/** One document's comparable identity values, by field. */
type Identity = Partial<Record<IdentityField, string>>;

/** The documents whose identity is compared: bill files and the discharge summary (BR5.3). */
export interface IdentityDocument {
  readonly fileId: FileId;
  readonly pages: readonly PageInBuild[];
}

const SEALED: Readonly<Record<Exclude<IdentityField, "patientGender">, RestrictedField>> = {
  patientName: "patientName",
  patientAge: "patientAge",
  uhid: "uhid",
};

async function identityOf(
  ring: KeyRing,
  sessionId: SessionId,
  doc: IdentityDocument,
  settings: AnalysisSettings,
): Promise<Identity> {
  const identity: Identity = {};
  for (const page of doc.pages) {
    for (const value of page.record.headerFields) {
      const field = value.field as IdentityField;
      if (
        !(IDENTITY_FIELDS as readonly string[]).includes(field) ||
        identity[field] !== undefined
      ) {
        continue;
      }
      const line =
        field === "patientAge" ? settings.lowConfidenceNumbers : settings.lowConfidenceText;
      if (value.confidence < line) continue; // a value read below its low line is not compared
      if ("sealed" in value) {
        if (field === "patientGender") continue;
        const opened = await openSealed(ring, sessionId, SEALED[field], value.sealed);
        if (!opened.ok) continue;
        const normal =
          field === "patientName"
            ? normaliseName(opened.value)
            : field === "uhid"
              ? normaliseUhid(opened.value)
              : normaliseAge(opened.value);
        if (normal) identity[field] = normal;
      } else if (field === "patientGender") {
        const gender = genderOf(value.text);
        if (gender) identity.patientGender = gender;
      }
    }
  }
  return identity;
}

/**
 * Compares patient name, age, gender and UHID across documents (BR5.3): two documents whose
 * normalised values differ, both read at or above the low line, give an `identity-mismatch`
 * issue naming both files and the field. Values below the line, and documents that do not print
 * a field, are not compared. Each document is opened once; the pairs are compared on the
 * normalised values in memory.
 */
export async function compareIdentities(
  ring: KeyRing,
  sessionId: SessionId,
  documents: readonly IdentityDocument[],
  settings: AnalysisSettings,
): Promise<Result<Omit<ConsistencyIssueRecord, "caseId">[]>> {
  const identities: { fileId: FileId; identity: Identity }[] = [];
  for (const doc of documents) {
    identities.push({
      fileId: doc.fileId,
      identity: await identityOf(ring, sessionId, doc, settings),
    });
  }
  const issues: Omit<ConsistencyIssueRecord, "caseId">[] = [];
  for (const field of IDENTITY_FIELDS) {
    for (let a = 0; a < identities.length; a += 1) {
      for (let b = a + 1; b < identities.length; b += 1) {
        const left = identities[a].identity[field];
        const right = identities[b].identity[field];
        if (left === undefined || right === undefined || left === right) continue;
        const fileIds = [identities[a].fileId, identities[b].fileId];
        issues.push({
          issueId: `identity-mismatch:${field}:${fileIds.join(":")}`,
          kind: "identity-mismatch",
          checkId: checkIdOf("DOC-03") as CheckId,
          fileIds,
          lineIds: [],
          fields: [field],
          resolved: false,
        });
      }
    }
  }
  return ok(issues);
}
