/**
 * The text catalogue: every piece of user-facing English text in the skeleton (NFR13.1).
 * Errors reach people only through message keys of the form `error.<code in lower kebab
 * case>` (BR1.6); the contracts unit itself holds no user-facing text.
 *
 * Client-safe: no runtime imports, so screens and the server's route layer both use it.
 * The wording is plain and never encourages withholding payment (C10).
 */
import type { ErrorCode } from "@/contracts/types/errors";

/** Text for every error code that can reach a browser, keyed by its message key. */
const ERROR_TEXT = {
  "error.session-invalid":
    "Your session has ended or could not be found. Start again from the first screen.",
  "error.gate-not-passed":
    "Please read the notice, give your consent and complete the declarations first.",
  "error.declaration-incomplete":
    "Please complete the declarations. One that is needed for this patient is missing.",
  "error.validation-failed": "Something in the request was not in the expected form. Try again.",
  "error.limit-files": "You can add up to 20 files for one check. Remove a file to add another.",
  "error.limit-file-size": "This file is too large. Each file must be 25 MB or smaller.",
  "error.limit-pages": "One check can take up to 60 pages. Remove some pages to add more.",
  "error.upload-offset-mismatch":
    "Part of the upload was out of step. It will carry on from where it stopped.",
  "error.checksum-mismatch": "The file did not arrive intact. Please send it again.",
  "error.password-required": "This PDF is protected. Enter its password to open it.",
  "error.password-wrong": "That password did not open the PDF. Try again.",
  "error.job-running": "Your documents are still being checked. Please wait a moment.",
  "error.not-found": "We could not find that item.",
  "error.store-unavailable": "We could not save that just now. Please try again in a moment.",
  "error.not-signed-in": "Please sign in to use the internal tools.",
  "error.role-denied": "Your role does not allow this action.",
  "error.missing-provenance": "Add the source, dates, version, owner and review date first.",
  "error.not-approved": "This change has already been closed.",
  "error.promotion-required": "A check can only go live through a promotion.",
  "error.promotion-gate-failed": "This check has not met the accuracy needed to go live.",
  "error.schema-version-unknown": "This file uses a version we do not know.",
  "error.unlisted-field": "This file has a field we do not accept.",
  "error.step-up-required": "Please sign in again to confirm this action.",
  "error.library-busy": "The rule library is being changed by someone else. Please try again.",
  "error.rate-limited": "Too many requests in a short time. Please wait a minute and try again.",
  "error.origin-rejected": "This request did not come from our site, so it was refused.",
  "error.not-implemented": "This part of the service is not available yet.",
  "error.internal": "Something went wrong on our side. Please try again.",
  // test-set-quality (U10, Bolt 24; change note CN-39). Staff-facing: the internal tools only.
  "error.real-bills-not-allowed":
    "Real bills cannot be added until the data-residency decision has been recorded.",
  "error.beta-off": "The closed beta has ended, so beta bills are no longer taken.",
  "error.same-person": "Another staff member must do this step.",
  "error.labels-complete": "This bill already has both labels.",
  "error.labels-incomplete": "Both labels are needed before the bill can be reconciled.",
  "error.already-reconciled": "This bill has already been reconciled.",
  "error.already-in-force": "A residency decision is already in force.",
  // test-set-quality (U10, Bolt 26; change notes CN-39 and CN-45). Staff-facing.
  "error.run-bills-invalid":
    "This result names a bill that is not registered or was withdrawn before the run.",
  "error.already-imported": "This accuracy run has already been imported.",
  "error.service-not-approved":
    "This run read real bills on a service that is not approved for them.",
  "error.library-changed":
    "The rule library changed while this was being done. Please check the run and try again.",
  "error.export-too-large": "This selection is larger than 2 GiB. Please choose fewer bills.",
  // document-intake (U3, Bolt 27; change note CN-DI2). Limit texts name the limit (BR2.5).
  "error.bill-stage-required": "Tell us whether this is a final bill or an interim bill first.",
  "error.unsupported-format": "We can read PDF, JPEG, PNG, WebP and HEIC files only.",
  "error.already-uploaded": "You have already added this file.",
  "error.file-damaged": "We could not open this file. It may be damaged. Try another copy.",
  "error.password-attempts-used":
    "That password did not work five times. Remove this PDF or upload an unprotected copy.",
  "error.replacement-not-one-page": "A replacement must be a single page. Please choose one page.",
  "error.timed-out": "This file took too long to open. Try another copy or a smaller file.",
  // internal-ui label drafts (CN-IU3).
  "error.draft-stale": "This draft was changed in another tab. Reload to see the latest draft.",
  "error.draft-too-large": "This draft is too big to save. Submit the labels or remove some rows.",
} as const;

/** Labels and sentences on the skeleton screens and around the report's own wording. */
const SCREEN_TEXT = {
  "app.title": "Hospital Bill Check",
  "app.skeleton-note": "Test version: use made-up bills only. Never upload a real bill.",
  "start.heading": "Check a hospital bill",
  "start.starting": "Getting things ready…",
  "start.notice-heading": "Before you start",
  "start.notice-body":
    "We read the bill you upload to look for things worth asking the hospital about. The file you upload is deleted as soon as it has been read. Nothing is kept after you finish or discard.",
  "start.notice-shown": "I have read the notice above",
  "start.processing-consent": "I agree that my documents are read to prepare this check",
  "start.declarations-heading": "About the patient",
  "start.relationship": "Who is the patient to you?",
  "start.relationship.self": "I am the patient",
  "start.relationship.spouse": "My spouse",
  "start.relationship.parent": "My parent",
  "start.relationship.child": "My child",
  "start.relationship.other-family": "Another family member",
  "start.relationship.authorised-representative": "I am an authorised representative",
  "start.relationship.professional": "I am helping as a professional",
  "start.authorised-to-share": "I am allowed to share these documents",
  "start.patient-is-minor": "The patient is under 18",
  "start.guardian-declared": "I am the patient's parent or legal guardian",
  "start.patient-deceased": "The patient has passed away",
  "start.adult-consent": "The patient agrees, or I have the authority to act for them",
  "start.continue": "Continue",
  "start.need-notice": "Please confirm you have read the notice.",
  "start.need-consent": "Please agree to your documents being read, or close this page.",
  "start.need-authorised": "Please confirm you are allowed to share these documents.",
  "start.need-guardian": "For a patient under 18, a parent or legal guardian must confirm.",
  "start.need-adult-consent":
    "Please confirm the patient agrees, or that you have the authority to act for them.",
  "upload.heading": "Upload the bill",
  "upload.choose": "Choose bill files (PDF or photo)",
  "upload.hint": "Up to 20 files, each 25 MB or smaller.",
  "upload.send": "Upload",
  "upload.sending": "Uploading",
  "upload.done": "Uploaded",
  "upload.failed": "Not uploaded",
  "upload.none-chosen": "Choose at least one file first.",
  "upload.start-check": "Start check",
  "progress.heading": "Checking your bill",
  "progress.step.read": "Reading the documents",
  "progress.step.bill-model": "Putting the bill together",
  "progress.step.checks": "Running the checks",
  "progress.step.findings": "Collecting what is worth asking",
  "progress.step.report": "Preparing the report",
  "progress.state.pending": "Waiting",
  "progress.state.running": "In progress",
  "progress.state.done": "Done",
  "progress.state.failed": "Could not finish",
  "progress.failed-pages": "Some pages could not be read. Checks that need them could not run.",
  "progress.job-failed": "The check could not finish. Please start again.",
  "progress.open-report": "See the report",
  "report.heading": "Your report",
  // The skeleton report screen's part headings (findings-report plan Step 21). The parts' own
  // wording comes from the report content; family-ui replaces these with its real screens.
  "report.part.limitations": "What this check can and cannot tell you",
  "report.part.summary": "Summary",
  "report.part.breakdown": "Bill Breakdown",
  "report.part.findings": "What we found",
  "report.part.appendix": "Every line we read",
  "report.checks-heading": "Checks",
  "report.checks-performed": "Checks we ran",
  "report.part.next-steps": "What to do next",
  "report.part.desk-summary": "For the billing desk",
  "report.part.disclaimers": "Please note",
  "report.still-checking": "Still checking. This part will appear when the check finishes.",
  "report.content-version": "Wording version",
  "report.rule-version": "Rule library version",
  "report.reference-versions": "Reference data versions",
  "report.generated-at": "Prepared at",
  "report.download-pdf": "Download PDF",
  "report.pdf-ready": "The PDF was made on this device. Nothing was sent to us.",
  "report.discard": "Discard everything",
  "report.finish": "I'm done",
  "report.ended": "Everything from this check has been deleted.",
  "report.start-again": "Start a new check",
  "common.loading": "Loading…",
  "common.back-to-start": "Back to the first screen",
} as const;

/**
 * The internal tools' screen text (internal-ui functional-spec W1 to W4, I1; code-generation Steps 14
 * to 18). Staff-facing, plain English; no family data and no server reason ever appears in it.
 */
const INTERNAL_TEXT = {
  "internal.title": "Internal tools",
  "internal.skip-link": "Skip to main content",
  "internal.nav-label": "Internal tools areas",
  "internal.sign-out": "Sign out",
  "internal.signing-out": "Signing out…",
  "internal.signed-in-as": "Signed in as",
  "internal.try-again": "Try again",
  "internal.sending": "Sending…",
  "internal.sign-in.heading": "Sign in to the internal tools",
  "internal.sign-in.button": "Continue with passkey or code",
  "internal.sign-in.logged": "Every access to personal data is logged.",
  "internal.sign-in.failed": "We couldn't sign you in. Check your details and try again.",
  "internal.sign-in.second-step": "This account needs the second step to sign in.",
  "internal.guard-failed.heading": "Can't check your sign-in",
  "internal.guard-failed.body": "We can't check your sign-in right now. Try again in a moment.",
  "internal.no-access.heading": "No access",
  "internal.no-access.body": "Your role can't open this page. Ask the ops team if you need it.",
  "internal.not-found.heading": "Not found",
  "internal.not-found.body": "We couldn't find this page or record.",
  "internal.back-home": "Back to the internal tools home",
  "internal.session-ended": "Your session has ended. Sign in again to continue.",
  "internal.sign-in-again": "Sign in again",
  "internal.role-denied": "Your role can't do this.",
  "internal.rate-limited-wait": "Wait a minute, then try again.",
  "internal.error-summary": "There is a problem",
  "internal.reference": "Reference",
  "internal.step-up.needed": "This needs a fresh second factor.",
  "internal.step-up.button": "Confirm it's you",
  "internal.step-up.confirmed": "Confirmed. Press the button again to finish.",
  "internal.confirm.cancel": "Cancel",
  "internal.reason.label": "Reason",
  "internal.reason.hint": "Say why, in a sentence. It is kept with the record.",
  "internal.table.empty": "Nothing to show.",
  "internal.table.more": "Show more",
  "internal.state.live": "Live",
  "internal.state.shadow": "Shadow",
  "internal.state.off": "Off",
  "internal.state.proposed": "Proposed",
  "internal.state.published": "Published",
  "internal.state.withdrawn": "Withdrawn",
  "internal.state.in-set": "In the set",
  "internal.state.awaiting-redaction": "Awaiting redaction",
  "internal.state.awaiting-check": "Awaiting the identifier check",
  "internal.state.pending": "Pending",
  "internal.state.applied": "Applied",
  "internal.state.failed": "Failed",
  "internal.area.rules": "Rule library",
  "internal.area.test-set": "Test set",
  "internal.area.quality": "Quality",
  "internal.area.admin": "Admin",
  "internal.area.support": "Support",
  "internal.home.heading": "Internal tools",
  "internal.home.intro": "Choose what you want to work on. You see only what your role allows.",
  "internal.page.rules-checks": "Checks",
  "internal.page.rules-reference-items": "Reference items",
  "internal.page.rules-catalogue": "Catalogue entries",
  "internal.page.rules-labelling-settings": "Labelling settings",
  "internal.page.rules-changes": "Changes",
  "internal.page.rules-overdue": "Overdue reviews",
  "internal.page.rules-tools": "Library tools",
  "internal.page.test-set-bills": "Test bills",
  "internal.page.test-set-labelling": "Labelling queue",
  "internal.page.test-set-new": "Register a test bill",
  "internal.page.test-set-withdrawals": "Withdraw by reference code",
  "internal.page.test-set-quarantine": "Beta originals awaiting redaction",
  "internal.page.test-set-coverage": "Coverage",
  "internal.page.quality-runs": "Accuracy runs",
  "internal.page.quality-promotions": "Promotions",
  "internal.page.quality-dashboard": "Dashboard",
  "internal.page.quality-exports": "Exports",
  "internal.page.admin-accounts": "Staff accounts",
  "internal.page.admin-access-log": "Access log",
  "internal.page.admin-residency": "Residency decision",
  "internal.page.support": "Support material",
} as const;

/** The whole catalogue. */
export const TEXT = { ...ERROR_TEXT, ...SCREEN_TEXT, ...INTERNAL_TEXT } as const;

/** A key of the text catalogue. */
export type TextKey = keyof typeof TEXT;

/** The text for `key`. */
export function t(key: TextKey): string {
  return TEXT[key];
}

/** The message key for an error code: `error.<code in lower kebab case>` (BR1.6). */
export function errorKey(code: string): string {
  return `error.${code.toLowerCase().replace(/_/g, "-")}`;
}

/** True when the catalogue has text for `key`. */
export function hasText(key: string): key is TextKey {
  return Object.prototype.hasOwnProperty.call(TEXT, key);
}

/**
 * The catalogue text for an error code. A code with no text, or one the screen does not
 * know, gets the `INTERNAL` text (BR1.3). Screens use this rather than any server reason.
 */
export function errorText(code: ErrorCode | string): string {
  const key = errorKey(code);
  return hasText(key) ? TEXT[key] : TEXT["error.internal"];
}
