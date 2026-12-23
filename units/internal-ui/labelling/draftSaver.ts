import { LABEL_DRAFT_MAX_BYTES } from "@/contracts/shared/testSet/testSet";
import type { ApiClient, CallFailure } from "@/units/internal-ui/api/ApiClient";

/*
 * The label draft's saves (internal-ui W9 step 5; BR4.2, BR4.3; NFR1.5, NFR8.3; security-design
 * section 9; performance-design section 4; code-generation Step 35). One `PUT …/label-draft` a
 * minute while the form has changed, never two at once: a save still in flight when the next
 * minute comes is not doubled. Each save sends the revision it last read (`0` first, create-only).
 * - DRAFT_STALE (another tab saved), LABELS_COMPLETE (both labels are in) and NOT_FOUND (the bill
 *   left the set) stop saving for good; the last two also forget the form.
 * - DRAFT_TOO_LARGE, or a draft over 2 MiB measured here, shows "Too big to save" and sends nothing
 *   until the form changes.
 * - Any other failure shows "Draft not saved"; the next minute retries, and "Try again" saves now.
 * - On leaving, one `keepalive` save, only when its body is under 60 KiB.
 * Nothing is written to browser storage (BR2.3).
 */

/** The minute between saves. */
export const DRAFT_SAVE_INTERVAL_MS = 60_000;
/** The largest body of the leaving save: under 60 KiB (61,440 bytes). */
export const LEAVING_SAVE_MAX_BYTES = 61_440;

/** What the draft status line shows. */
export type DraftStatus =
  | { readonly kind: "none" }
  | { readonly kind: "unsaved" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved"; readonly at: string }
  | { readonly kind: "failed"; readonly error: CallFailure }
  | { readonly kind: "stale" }
  | { readonly kind: "too-large" }
  | { readonly kind: "stopped"; readonly code: "LABELS_COMPLETE" | "NOT_FOUND" }
  | { readonly kind: "ended" };

/** The UTF-8 byte length of a string. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export class DraftSaver {
  private revision: number;
  private changes = 0;
  private savedChanges = 0;
  private inFlight = false;
  private stopped = false;
  private statusNow: DraftStatus;

  constructor(
    private readonly client: ApiClient,
    private readonly testBillId: string,
    start: { readonly revision: number; readonly savedAt?: string },
    private readonly onStatus: (status: DraftStatus) => void,
  ) {
    this.revision = start.revision;
    this.statusNow = start.savedAt ? { kind: "saved", at: start.savedAt } : { kind: "none" };
  }

  get status(): DraftStatus {
    return this.statusNow;
  }

  /** True while the form has changes no save has sent. */
  get dirty(): boolean {
    return this.changes !== this.savedChanges;
  }

  /** True once saving has stopped for good. */
  get isStopped(): boolean {
    return this.stopped;
  }

  private set(status: DraftStatus) {
    this.statusNow = status;
    this.onStatus(status);
  }

  /** The form changed. */
  changed(): void {
    if (this.stopped) return;
    this.changes += 1;
    if (this.statusNow.kind !== "saving") this.set({ kind: "unsaved" });
  }

  /** The minute's save: only with unsaved changes, and never beside one in flight. */
  async tick(build: () => unknown): Promise<void> {
    if (this.stopped || this.inFlight || !this.dirty) return;
    if (this.statusNow.kind === "too-large") return;
    await this.save(build);
  }

  /** Saves now ("Try again"), unless stopped or a save is in flight. */
  async save(build: () => unknown): Promise<void> {
    if (this.stopped || this.inFlight) return;
    const at = this.changes;
    const body = { revision: this.revision, draft: build() };
    const text = JSON.stringify(body.draft);
    if (byteLength(text) > LABEL_DRAFT_MAX_BYTES) {
      this.set({ kind: "too-large" });
      return;
    }
    this.inFlight = true;
    this.set({ kind: "saving" });
    const answer = await this.client.call("PUT /test-bills/{testBillId}/label-draft", {
      params: { testBillId: this.testBillId },
      body,
    });
    this.inFlight = false;
    if (this.stopped) return;
    if (answer.ok) {
      const data = (answer.data ?? {}) as { revision?: unknown; savedAt?: unknown };
      if (typeof data.revision === "number") this.revision = data.revision;
      this.savedChanges = at;
      const savedAt = typeof data.savedAt === "string" ? data.savedAt : new Date().toISOString();
      this.set(this.dirty ? { kind: "unsaved" } : { kind: "saved", at: savedAt });
      return;
    }
    this.refused(answer);
  }

  private refused(answer: CallFailure) {
    if (answer.kind === "session-ended") {
      this.stopped = true;
      this.set({ kind: "ended" });
    } else if (answer.code === "DRAFT_STALE") {
      this.stopped = true;
      this.set({ kind: "stale" });
    } else if (answer.code === "LABELS_COMPLETE" || answer.code === "NOT_FOUND") {
      this.stop(answer.code);
    } else if (answer.code === "DRAFT_TOO_LARGE") {
      this.set({ kind: "too-large" });
    } else {
      this.set({ kind: "failed", error: answer });
    }
  }

  /** Stops saving for good (the freeze, or the bill left the set). */
  stop(code: "LABELS_COMPLETE" | "NOT_FOUND"): void {
    this.stopped = true;
    this.set({ kind: "stopped", code });
  }

  /** The labels were submitted: the server deleted the draft, so the next save creates one. */
  submitted(): void {
    this.revision = 0;
    this.savedChanges = this.changes;
    this.set({ kind: "none" });
  }

  /**
   * The leaving save (`pagehide`): one `keepalive` save of the unsaved changes, only when the body
   * is under 60 KiB. A bigger draft relies on the last minute's save.
   */
  leave(build: () => unknown): boolean {
    if (this.stopped || !this.dirty) return false;
    const body = { revision: this.revision, draft: build() };
    if (byteLength(JSON.stringify(body)) >= LEAVING_SAVE_MAX_BYTES) return false;
    void this.client.call("PUT /test-bills/{testBillId}/label-draft", {
      params: { testBillId: this.testBillId },
      body,
      keepalive: true,
    });
    return true;
  }

  /** "Discard draft": `DELETE …/label-draft`; the next save creates a new draft. */
  async discard(): Promise<CallFailure | undefined> {
    const answer = await this.client.call("DELETE /test-bills/{testBillId}/label-draft", {
      params: { testBillId: this.testBillId },
    });
    if (!answer.ok) {
      if (answer.kind === "session-ended") this.refused(answer);
      return answer;
    }
    this.revision = 0;
    this.savedChanges = this.changes;
    if (!this.stopped) this.set({ kind: "none" });
    return undefined;
  }
}
