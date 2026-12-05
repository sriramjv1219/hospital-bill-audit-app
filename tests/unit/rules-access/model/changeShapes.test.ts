// Step 21 (data model layer, Bolt 13): the change and check state machines, the promotion record,
// the proposal warning, the anonymised-account shape and the access-log marker (BR2.6, BR2.7, BR4.1
// to BR4.8; NFR4.1, NFR7.5, NFR8.3). Synthetic data only: every name and subject is invented.
import { newId } from "@/contracts/server/ids/newId";
import {
  AccessLogEntry,
  StaffAccount,
  anonymisedPlaceholder,
} from "@/units/rules-access/model/access";
import {
  CHANGE_STATUSES,
  CHANGE_TRANSITIONS,
  ChangeWarning,
  MAX_WEB_EDITS,
  PromotionRef,
  canMoveChange,
  canMoveCheck,
  type CheckRoute,
  type CheckStanding,
} from "@/units/rules-access/model/library";

const AT = "2026-12-02T06:00:00.000Z";

const promotion = () => ({
  promotionId: newId("PromotionId"),
  checkId: "chk_duplicate-line",
  changeId: newId("ChangeId"),
  libraryVersion: 3,
  staffId: newId("StaffId"),
  staffSessionId: newId("StaffSessionId"),
  steppedUpAt: AT,
  promotedAt: AT,
});

function anonymised() {
  const staffId = newId("StaffId");
  return {
    staffId,
    displayName: anonymisedPlaceholder(staffId),
    roles: ["ops"],
    issuer: "https://fake-provider.test",
    subject: anonymisedPlaceholder(staffId),
    active: false,
    createdAt: AT,
    deactivatedAt: AT,
    anonymisedAt: AT,
    anonymisedBy: newId("StaffId"),
  };
}

describe("change state machine (BR2.6, BR2.7)", () => {
  it("lets only a proposed change move, to approved, withdrawn or stale", () => {
    expect(canMoveChange("proposed", "approved")).toBe(true);
    expect(canMoveChange("proposed", "withdrawn")).toBe(true);
    expect(canMoveChange("proposed", "stale")).toBe(true);
  });

  it("never moves a closed change, and never moves a change to proposed", () => {
    for (const from of CHANGE_STATUSES) {
      expect(canMoveChange(from, "proposed")).toBe(false);
      if (from !== "proposed") {
        for (const to of CHANGE_STATUSES) expect(canMoveChange(from, to)).toBe(false);
      }
    }
    expect(Object.isFrozen(CHANGE_TRANSITIONS)).toBe(true);
  });
});

describe("check state machine (BR4.1 to BR4.7)", () => {
  const STANDINGS: CheckStanding[] = ["none", "shadow", "off", "live", "retired"];
  const ROUTES: CheckRoute[] = ["ordinary", "switch-now", "promotion", "sync"];
  const allowed = new Set([
    "none>shadow:sync",
    "shadow>off:ordinary",
    "shadow>off:switch-now",
    "off>shadow:ordinary",
    "off>shadow:switch-now",
    "shadow>live:promotion",
    "live>shadow:ordinary",
    "live>shadow:switch-now",
    "live>off:ordinary",
    "live>off:switch-now",
    "shadow>retired:sync",
    "off>retired:sync",
    "live>retired:sync",
    "retired>shadow:sync",
  ]);

  it("allows exactly the listed moves, and refuses every other one", () => {
    for (const from of STANDINGS) {
      for (const to of STANDINGS) {
        for (const route of ROUTES) {
          expect([`${from}>${to}:${route}`, canMoveCheck(from, to, route)]).toEqual([
            `${from}>${to}:${route}`,
            allowed.has(`${from}>${to}:${route}`),
          ]);
        }
      }
    }
  });

  it("reaches live only from shadow and only by promotion (BR4.1)", () => {
    for (const from of STANDINGS) {
      for (const route of ROUTES) {
        expect(canMoveCheck(from, "live", route)).toBe(from === "shadow" && route === "promotion");
      }
    }
  });

  it("never lets an ordinary change or switch now touch a retired or new check", () => {
    for (const route of ["ordinary", "switch-now", "promotion"] as const) {
      expect(canMoveCheck("retired", "shadow", route)).toBe(false);
      expect(canMoveCheck("none", "shadow", route)).toBe(false);
      expect(canMoveCheck("live", "retired", route)).toBe(false);
    }
  });
});

describe("promotion record and proposal warning", () => {
  it("accepts a whole promotion record", () => {
    expect(PromotionRef.safeParse(promotion()).success).toBe(true);
  });

  it("refuses unknown fields, a missing session and a bad promotion ID", () => {
    expect(PromotionRef.safeParse({ ...promotion(), note: "x" }).success).toBe(false);
    const noSession: Record<string, unknown> = { ...promotion() };
    delete noSession.staffSessionId;
    expect(PromotionRef.safeParse(noSession).success).toBe(false);
    expect(PromotionRef.safeParse({ ...promotion(), promotionId: "prm_short" }).success).toBe(
      false,
    );
    expect(PromotionRef.safeParse({ ...promotion(), libraryVersion: 0 }).success).toBe(false);
  });

  it("gives the live-threshold warning only in its fixed shape", () => {
    const warning = {
      code: "live-threshold-change",
      checkId: "chk_duplicate-line",
      promotionRecordId: newId("PromotionId"),
    };
    expect(ChangeWarning.safeParse(warning).success).toBe(true);
    expect(ChangeWarning.safeParse({ ...warning, code: "other" }).success).toBe(false);
    expect(ChangeWarning.safeParse({ ...warning, extra: 1 }).success).toBe(false);
  });

  it("caps a web approval at 2,000 edits (performance design 3)", () => {
    expect(MAX_WEB_EDITS).toBe(2_000);
  });
});

describe("anonymised account (NFR8.3)", () => {
  it("accepts an inactive account holding only the placeholder", () => {
    expect(StaffAccount.safeParse(anonymised()).success).toBe(true);
  });

  it("can never be active", () => {
    expect(StaffAccount.safeParse({ ...anonymised(), active: true }).success).toBe(false);
  });

  it("keeps no real name or subject", () => {
    expect(
      StaffAccount.safeParse({ ...anonymised(), displayName: "Synthetic Former Person" }).success,
    ).toBe(false);
    expect(
      StaffAccount.safeParse({ ...anonymised(), subject: "synthetic-subject-9" }).success,
    ).toBe(false);
  });

  it("needs who anonymised it together with when", () => {
    const noBy: Record<string, unknown> = { ...anonymised() };
    delete noBy.anonymisedBy;
    expect(StaffAccount.safeParse(noBy).success).toBe(false);
    const noAt: Record<string, unknown> = { ...anonymised() };
    delete noAt.anonymisedAt;
    expect(StaffAccount.safeParse(noAt).success).toBe(false);
  });
});

describe("access-log marker", () => {
  const entry = (action: string, marker?: string) => ({
    accessLogId: newId("AccessLogId"),
    staffId: newId("StaffId"),
    at: AT,
    action,
    targetType: "staff-account",
    targetId: newId("StaffId"),
    outcome: "allowed",
    channel: "web",
    ...(marker === undefined ? {} : { marker }),
  });

  it("allows the anonymised marker on an account-deactivated entry", () => {
    expect(AccessLogEntry.safeParse(entry("account-deactivated", "anonymised")).success).toBe(true);
  });

  it("refuses the marker on any other action, and any other marker", () => {
    expect(AccessLogEntry.safeParse(entry("account-activated", "anonymised")).success).toBe(false);
    expect(AccessLogEntry.safeParse(entry("account-deactivated", "erased")).success).toBe(false);
  });
});
