// Step 14 (data model layer, Bolt 12): the account, session, access-log, outbox, login-state and
// counter shapes refuse unknown fields and bad values (BR9.2, BR9.5, BR11.5; NFR7.4, NFR7.14).
// Synthetic data only: every name and subject is invented.
import { newId } from "@/contracts/server/ids/newId";
import {
  AccessLogEntry,
  LoginState,
  OutboxRow,
  RateCounter,
  Roles,
  StaffAccount,
  StaffSession,
} from "@/units/rules-access/model/access";

const AT = "2026-12-02T06:00:00.000Z";
const HASH = "a".repeat(64);

const account = () => ({
  staffId: newId("StaffId"),
  displayName: "Synthetic Ops Person",
  roles: ["ops"],
  issuer: "https://fake-provider.test",
  subject: "synthetic-subject-1",
  active: true,
  createdAt: AT,
});

const session = () => ({
  staffSessionId: newId("StaffSessionId"),
  tokenHash: HASH,
  staffId: newId("StaffId"),
  startedAt: AT,
  lastActivityAt: AT,
  expiresAt: "2026-12-02T14:00:00.000Z",
});

const entry = () => ({
  accessLogId: newId("AccessLogId"),
  staffId: newId("StaffId"),
  at: AT,
  action: "read",
  targetType: "test-bill",
  targetId: newId("TestBillId"),
  outcome: "allowed",
  channel: "web",
});

describe("StaffAccount (BR9.5, BR9.6)", () => {
  it("accepts a well-formed account, with or without who made it", () => {
    expect(StaffAccount.safeParse(account()).success).toBe(true);
    expect(StaffAccount.safeParse({ ...account(), createdBy: newId("StaffId") }).success).toBe(
      true,
    );
  });

  it("refuses an unknown field, a password or a secret field, at the top level", () => {
    for (const extra of [{ password: "x" }, { clientSecret: "x" }, { note: "free text" }]) {
      expect(StaffAccount.safeParse({ ...account(), ...extra }).success).toBe(false);
    }
  });

  it("refuses no role, an unknown role, a repeated role and more than three roles", () => {
    for (const roles of [
      [],
      ["admin"],
      ["ops", "ops"],
      ["ops", "support", "domain-admin", "ops"],
    ]) {
      expect(StaffAccount.safeParse({ ...account(), roles }).success).toBe(false);
    }
    expect(Roles.safeParse(["ops", "domain-admin", "support"]).success).toBe(true);
  });

  it("refuses an empty or over-long display name and subject, and a malformed staff ID", () => {
    expect(StaffAccount.safeParse({ ...account(), displayName: "" }).success).toBe(false);
    expect(StaffAccount.safeParse({ ...account(), displayName: "n".repeat(101) }).success).toBe(
      false,
    );
    expect(StaffAccount.safeParse({ ...account(), subject: "s".repeat(257) }).success).toBe(false);
    expect(StaffAccount.safeParse({ ...account(), staffId: "stf_short" }).success).toBe(false);
  });
});

describe("StaffSession (BR9.2; NFR7.4)", () => {
  it("accepts an open and an ended session", () => {
    expect(StaffSession.safeParse(session()).success).toBe(true);
    const ended = { ...session(), endedAt: AT, endReason: "signed-out" };
    expect(StaffSession.safeParse(ended).success).toBe(true);
  });

  it("keeps only a 64-hex token hash: a raw token or a short hash is refused", () => {
    expect(StaffSession.safeParse({ ...session(), tokenHash: "abc" }).success).toBe(false);
    expect(StaffSession.safeParse({ ...session(), tokenHash: "A".repeat(64) }).success).toBe(false);
    expect(StaffSession.safeParse({ ...session(), token: "raw" }).success).toBe(false);
  });

  it("refuses an unknown end reason and a session ID of another kind", () => {
    expect(StaffSession.safeParse({ ...session(), endReason: "mystery" }).success).toBe(false);
    expect(
      StaffSession.safeParse({ ...session(), staffSessionId: newId("SessionId") }).success,
    ).toBe(false);
  });
});

describe("AccessLogEntry (BR11.5)", () => {
  it("accepts an entry of fixed words and IDs, and one with no staff ID or target", () => {
    expect(AccessLogEntry.safeParse(entry()).success).toBe(true);
    const refused = { ...entry(), staffId: undefined, targetId: undefined };
    delete refused.staffId;
    delete refused.targetId;
    expect(
      AccessLogEntry.safeParse({ ...refused, action: "sign-in-refused", targetType: "other" })
        .success,
    ).toBe(true);
  });

  it("refuses an action, target type, outcome or channel off its fixed list", () => {
    for (const bad of [
      { action: "delete" },
      { targetType: "family-case" },
      { outcome: "maybe" },
      { channel: "email" },
    ]) {
      expect(AccessLogEntry.safeParse({ ...entry(), ...bad }).success).toBe(false);
    }
  });

  it("refuses free text: an unknown field and a target over 80 characters", () => {
    expect(AccessLogEntry.safeParse({ ...entry(), note: "who knows" }).success).toBe(false);
    expect(AccessLogEntry.safeParse({ ...entry(), targetId: "x".repeat(81) }).success).toBe(false);
  });
});

describe("OutboxRow, LoginState and RateCounter", () => {
  it("accept their well-formed shapes", () => {
    expect(OutboxRow.safeParse({ entry: entry() }).success).toBe(true);
    expect(
      LoginState.safeParse({
        stateHash: HASH,
        purpose: "step-up",
        staffSessionId: newId("StaffSessionId"),
        createdAt: AT,
        expiresAt: AT,
      }).success,
    ).toBe(true);
    expect(
      RateCounter.safeParse({ counterKey: `sign-in:${"0".repeat(32)}`, windowStart: AT, count: 1 })
        .success,
    ).toBe(true);
  });

  it("refuse a raw state value, a raw client address in a counter key and an unknown purpose", () => {
    expect(
      LoginState.safeParse({
        stateHash: "raw-state",
        purpose: "sign-in",
        createdAt: AT,
        expiresAt: AT,
      }).success,
    ).toBe(false);
    expect(
      LoginState.safeParse({ stateHash: HASH, purpose: "reset", createdAt: AT, expiresAt: AT })
        .success,
    ).toBe(false);
    expect(
      RateCounter.safeParse({ counterKey: "sign-in:203.0.113.9", windowStart: AT, count: 1 })
        .success,
    ).toBe(false);
    expect(
      RateCounter.safeParse({ counterKey: `sign-in:${"0".repeat(32)}`, windowStart: AT, count: 0 })
        .success,
    ).toBe(false);
  });
});
