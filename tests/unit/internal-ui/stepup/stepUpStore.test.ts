/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 17 (W3; BR2.2, BR2.3; NFR7.5): the step-up kept fields keep only
// the allowlisted fields, for one round trip, for at most 15 minutes.
import {
  allowedFields,
  KEPT_FIELD_MAX,
  KEPT_FIELDS,
  KEPT_FOR_MS,
  keepForStepUp,
  takeKept,
  type KeptStorage,
} from "@/units/internal-ui/stepup/stepUpStore";

const CHECK = "PUT /rules/checks/{checkId}/state";
const PAGE = "/internal/rules/checks/LOS-01";
const NOW = 1_800_000_000_000;

function memory(): KeptStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
}

describe("allowedFields", () => {
  it("keeps only the action's named string fields", () => {
    expect(
      allowedFields(CHECK, { state: "shadow", reason: "r", label: "x", pageImage: "data:" }),
    ).toEqual({ state: "shadow", reason: "r" });
  });

  it("keeps nothing for an action that is not listed", () => {
    expect(allowedFields("POST /test-bills/{testBillId}/labels", { reason: "r" })).toEqual({});
  });

  it("drops non-string and overlong values", () => {
    expect(allowedFields(CHECK, { state: 3, reason: "a".repeat(KEPT_FIELD_MAX + 1) })).toEqual({});
    expect(allowedFields(CHECK, { reason: "a".repeat(KEPT_FIELD_MAX) }).reason).toHaveLength(
      KEPT_FIELD_MAX,
    );
  });

  it("lists exactly the two step-up actions with kept fields", () => {
    expect(Object.keys(KEPT_FIELDS).sort()).toEqual(
      [CHECK, "POST /rules/changes/{changeId}/approve"].sort(),
    );
  });
});

describe("keepForStepUp and takeKept", () => {
  it("keeps the fields under one key per page and gives them back once", () => {
    const storage = memory();
    keepForStepUp(
      PAGE,
      CHECK,
      { state: "off", reason: "noisy", extra: "no" },
      { now: NOW, storage },
    );
    expect([...storage.items.keys()]).toEqual([`hbc-stepup:${PAGE}`]);
    expect(storage.items.get(`hbc-stepup:${PAGE}`)).not.toContain("extra");
    expect(takeKept(PAGE, { now: NOW + 1000, storage })).toEqual({
      action: CHECK,
      fields: { state: "off", reason: "noisy" },
      savedAt: NOW,
    });
    expect(takeKept(PAGE, { now: NOW + 1000, storage })).toBeUndefined();
    expect(storage.items.size).toBe(0);
  });

  it("drops kept fields older than 15 minutes, or from the future", () => {
    const storage = memory();
    keepForStepUp(PAGE, CHECK, { reason: "r" }, { now: NOW, storage });
    expect(takeKept(PAGE, { now: NOW + KEPT_FOR_MS + 1, storage })).toBeUndefined();
    expect(storage.items.size).toBe(0);
    keepForStepUp(PAGE, CHECK, { reason: "r" }, { now: NOW, storage });
    expect(takeKept(PAGE, { now: NOW - 1, storage })).toBeUndefined();
  });

  it("answers nothing for another page", () => {
    const storage = memory();
    keepForStepUp(PAGE, CHECK, { reason: "r" }, { now: NOW, storage });
    expect(takeKept("/internal/rules/checks/LOS-02", { now: NOW, storage })).toBeUndefined();
  });

  it("refuses a malformed or tampered entry, and filters fields again", () => {
    const storage = memory();
    const key = `hbc-stepup:${PAGE}`;
    storage.setItem(key, "{not json");
    expect(takeKept(PAGE, { now: NOW, storage })).toBeUndefined();
    storage.setItem(key, JSON.stringify({ action: CHECK, savedAt: "x", fields: {} }));
    expect(takeKept(PAGE, { now: NOW, storage })).toBeUndefined();
    storage.setItem(key, JSON.stringify({ action: CHECK, savedAt: NOW, fields: null }));
    expect(takeKept(PAGE, { now: NOW, storage })).toBeUndefined();
    storage.setItem(
      key,
      JSON.stringify({ action: CHECK, savedAt: NOW, fields: { reason: "r", label: "secret" } }),
    );
    expect(takeKept(PAGE, { now: NOW, storage })?.fields).toEqual({ reason: "r" });
  });

  it("keeps nothing when storage refuses, and survives a failing read", () => {
    const full: KeptStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => undefined,
    };
    expect(() => keepForStepUp(PAGE, CHECK, { reason: "r" }, { storage: full })).not.toThrow();
    expect(takeKept(PAGE, { storage: full })).toBeUndefined();
  });

  it("uses the tab's sessionStorage by default and never localStorage", () => {
    keepForStepUp(PAGE, CHECK, { state: "shadow" });
    expect(window.sessionStorage.getItem(`hbc-stepup:${PAGE}`)).not.toBeNull();
    expect(window.localStorage.length).toBe(0);
    expect(takeKept(PAGE)?.fields).toEqual({ state: "shadow" });
    expect(window.sessionStorage.length).toBe(0);
  });
});
