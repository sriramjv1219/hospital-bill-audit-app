/*
 * The step-up kept fields (internal-ui W3; BR2.2, BR2.3; NFR7.5; security-design section 5; code-
 * generation Step 17). The one module of the unit that touches `sessionStorage` (lint enforces it).
 * One key per page, `hbc-stepup:<pagePath>`, holding `{ action, fields, savedAt }`, for one round
 * trip to the provider: read and deleted at once on return, and deleted unused after 15 minutes.
 * The allowlist is closed: a field is kept only if it is named here for its action. Never kept: page
 * pictures, labels, drafts, reference codes, consent fields, run files, CSV contents.
 */

/** The fields each step-up action may keep (W3's table); every other action keeps none. */
export const KEPT_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "PUT /rules/checks/{checkId}/state": Object.freeze(["state", "reason"]),
  "POST /rules/changes/{changeId}/approve": Object.freeze(["selfApprovalReason"]),
});

/** How long kept fields may wait for the return: 15 minutes. */
export const KEPT_FOR_MS = 15 * 60 * 1000;

/** The longest kept text field: the longest reason the API takes. */
export const KEPT_FIELD_MAX = 2_000;

const PREFIX = "hbc-stepup:";

/** What is kept for one page. */
export interface KeptAction {
  readonly action: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly savedAt: number;
}

/** The storage this module uses; tests pass a fake. */
export interface KeptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function tabStorage(): KeptStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Only the allowlisted string fields of the action, each at most KEPT_FIELD_MAX characters. */
export function allowedFields(
  action: string,
  fields: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const allowed = KEPT_FIELDS[action] ?? [];
  const out: Record<string, string> = {};
  for (const name of allowed) {
    const value = fields[name];
    if (typeof value === "string" && value.length <= KEPT_FIELD_MAX) out[name] = value;
  }
  return out;
}

/** Keeps the action's allowed fields for `pagePath` before the browser leaves for step-up. */
export function keepForStepUp(
  pagePath: string,
  action: string,
  fields: Readonly<Record<string, unknown>>,
  options: { readonly now?: number; readonly storage?: KeptStorage } = {},
): void {
  const storage = options.storage ?? tabStorage();
  if (!storage) return;
  const kept: KeptAction = {
    action,
    fields: allowedFields(action, fields),
    savedAt: options.now ?? Date.now(),
  };
  try {
    storage.setItem(`${PREFIX}${pagePath}`, JSON.stringify(kept));
  } catch {
    // A full or blocked storage keeps nothing; the person types the fields again.
  }
}

/**
 * Takes the kept action of `pagePath`: deletes it at once, and answers it only when it is under 15
 * minutes old, well formed, and still within the allowlist.
 */
export function takeKept(
  pagePath: string,
  options: { readonly now?: number; readonly storage?: KeptStorage } = {},
): KeptAction | undefined {
  const storage = options.storage ?? tabStorage();
  if (!storage) return undefined;
  const key = `${PREFIX}${pagePath}`;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
    storage.removeItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const kept = parsed as Partial<KeptAction>;
  if (typeof kept.action !== "string" || typeof kept.savedAt !== "number") return undefined;
  if (typeof kept.fields !== "object" || kept.fields === null) return undefined;
  const now = options.now ?? Date.now();
  if (now - kept.savedAt > KEPT_FOR_MS || kept.savedAt > now) return undefined;
  return {
    action: kept.action,
    fields: allowedFields(kept.action, kept.fields),
    savedAt: kept.savedAt,
  };
}
