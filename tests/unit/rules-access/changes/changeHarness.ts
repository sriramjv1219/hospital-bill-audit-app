// Shared set-up for the Bolt 13 change tests (plan Step 25): the unit over an in-memory library and
// an in-memory access store, the synthetic sample library loaded by its builder account, and signed-in
// callers with a fresh second factor. Synthetic data only: every name and subject is invented.
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import type { StaffAccount } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import {
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { clock, NOW, provenance } from "../helpers";

/** A signed-in staff member with a fresh second factor. */
export interface Caller {
  readonly staffId: StaffId;
  readonly staffSessionId: StaffSessionId;
  readonly account: StaffAccount;
}

export interface ChangeHarness {
  readonly c: ReturnType<typeof clock>;
  readonly access: InMemoryAccessStore;
  readonly internal: InternalAccess;
  readonly library: InMemoryRulesAccessStore;
  readonly unit: RulesAccessUnit;
  /** The builder (ops and domain admin), who owns and loaded the sample library. */
  readonly builder: Caller;
  caller(roles: StaffRole[], options?: { staffId?: StaffId }): Promise<Caller>;
  /** Deactivates an account directly in the store (for owner and proposer checks). */
  deactivate(staffId: StaffId): Promise<void>;
  /** Makes a caller's second factor older than the 10-minute step-up window. */
  stale(caller: Caller): Promise<void>;
}

/** Builds the unit and loads the synthetic sample library (with the fixture's live checks when asked). */
export async function changeHarness(
  options: { fixtureStates?: boolean; load?: boolean } = {},
): Promise<ChangeHarness> {
  const c = clock();
  const access = new InMemoryAccessStore(c.now);
  const internal = new InternalAccess({
    store: access,
    settings: { cookieKey: Buffer.from(newSecretToken(), "base64url"), signedOutPath: "/internal" },
    now: c.now,
  });
  const library = new InMemoryRulesAccessStore();
  const unit = createRulesAccess({ store: library, access: internal, now: c.now });
  let n = 0;
  const caller = async (roles: StaffRole[], opts: { staffId?: StaffId } = {}): Promise<Caller> => {
    n += 1;
    const account: StaffAccount = {
      staffId: opts.staffId ?? (newId("StaffId") as StaffId),
      displayName: `Synthetic Person ${n}`,
      roles,
      issuer: "https://fake-provider.test",
      subject: `synthetic-change-${n}`,
      active: true,
      createdAt: NOW.toISOString(),
    };
    if (!access.seedAccount(account)) throw new Error("seed refused");
    const signed = await internal.core.signIn(
      { issuer: account.issuer, subject: account.subject, strongSignIn: true },
      { secondFactorAt: c.now().toISOString() },
    );
    if (!signed.ok) throw new Error("sign-in failed");
    return { staffId: account.staffId, staffSessionId: signed.value.staffSessionId, account };
  };
  const builder = await caller(["ops", "domain-admin"], { staffId: SAMPLE_STAFF_ID });
  if (options.load !== false) {
    const loaded = await loadSampleLibrary(unit, {
      now: NOW,
      ...(options.fixtureStates ? { fixtureStates: true } : {}),
    });
    if (!loaded.ok) throw new Error(`sample load failed: ${loaded.error.code}`);
  }
  // Later changes are proposed a minute after the launch load, so the change list orders them.
  c.advance(60_000);
  return {
    c,
    access,
    internal,
    library,
    unit,
    builder,
    caller,
    async deactivate(staffId) {
      await access.withAccountsLock((tx) =>
        tx.updateAccount(staffId, { active: false, deactivatedAt: c.now().toISOString() }),
      );
    },
    async stale(who) {
      await access.setSecondFactor(
        who.staffSessionId,
        new Date(c.now().getTime() - 11 * 60_000).toISOString(),
      );
    },
  };
}

/** A replace of the synthetic paracetamol ceiling, written against `before`, owned by `owner`. */
export function ceilingFix(before: number, paise: number, owner: string = SAMPLE_STAFF_ID) {
  return {
    targetType: "reference-item" as const,
    targetKey: "nppa-ceiling/nppa-paracetamol-500-tab",
    operation: "replace" as const,
    beforeRevision: before,
    after: {
      value: { ceilingPaisePerUnit: paise },
      unit: "tablet",
      ...provenance({ owner, effectiveFrom: "2026-01-01" }),
    },
  };
}

/** The input of a proposal by `who`. */
export function proposal(who: Caller, edits: unknown[], extra: Record<string, unknown> = {}) {
  return {
    staffId: who.staffId,
    edits,
    why: "synthetic correction",
    source: "SYNTHETIC - NOT REAL DATA",
    ...extra,
  };
}
