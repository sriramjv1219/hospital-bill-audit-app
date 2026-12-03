import "server-only";
import type { Result } from "@/contracts/types/errors";
import type {
  AccountRefInput,
  AddAccountInput,
  AuthorizeInput,
  ExportSnapshotFileInput,
  GrievanceTimelinesInput,
  ListInput,
  LogAccessInput,
  Page,
  PinnedSnapshot,
  RequireRoleInput,
  RulesAccess,
  SetRolesInput,
  SignInInput,
  SignOutInput,
  SnapshotAtInput,
  StaffRole,
} from "@/contracts/types/interfaces/units";
import type { ChangeId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, notImplemented, ok } from "@/contracts/server/errors/result";
import * as Ops from "@/contracts/server/schemas/operations";
import { guarded, operation } from "@/units/rules-access/boundary";
import type { AccessGate } from "@/units/rules-access/accessGate";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import {
  readImportFile,
  proposeImport,
  type ImportContext,
  type ImportFailure,
  type ImportPlan,
} from "@/units/rules-access/import/launchImport";
import {
  loadLaunchData,
  type LaunchLoadInput,
  type LaunchLoadReport,
} from "@/units/rules-access/import/launchLoad";
import { RulesLibrary, type RulesLibraryDeps } from "@/units/rules-access/library/rulesLibrary";
import { decodeSnapshotFile, encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { registerRulesAccessLabels } from "@/units/rules-access/telemetry/events";
import type { RulesAccessStore } from "@/units/rules-access/store/store";
import type { StoredRevision } from "@/units/rules-access/model/library";

/** What the rules-access unit is built with. */
export interface RulesAccessDeps {
  readonly store: RulesAccessStore;
  /**
   * Internal access (Bolt 12): accounts, sessions, sign-in, the role gate and the access log. When
   * absent, an in-memory access store with no provider is used: no one can sign in, so every
   * operation that needs a staff member is refused (fail closed).
   */
  readonly access?: InternalAccess;
  /** Replaces the library operations' gate; tests of the library pass their own. */
  readonly gate?: AccessGate;
  readonly now?: () => Date;
  readonly library?: Pick<RulesLibraryDeps, "bounds" | "fallbackMs">;
}

const PAGE_SIZE = 200;

/** The answer of an operation that belongs to a later group of the build plan. */
const later = () => Promise.resolve(notImplemented());

function row(revision: StoredRevision): Record<string, unknown> {
  return {
    itemType: revision.itemType,
    itemKey: revision.itemKey,
    revision: revision.revision,
    ended: revision.ended,
    effectiveFrom: revision.effectiveFrom,
    reviewDate: revision.reviewDate,
    source: revision.source,
    owner: revision.owner,
    libraryVersion: revision.libraryVersion,
    value: revision.value,
  };
}

/**
 * The rules-access unit (U9), the C13 facade (functional-spec.md; contract-summary.md C13). Every
 * operation checks its input with the strict contracts schema first and returns a `Result`;
 * nothing throws across the boundary (contracts BR1.1, BR1.5).
 *
 * Built in three groups (code-generation-plan.md). Bolt 11 implements the library reads and the
 * launch data path: `pinSnapshot`, `snapshotAt`, `grievanceTimelines`, `exportSnapshotFile`,
 * `loadSnapshotFile`, `listChecks` and `listItems`, plus the import and the builder's launch load.
 * Bolt 12 implements sign-in, roles, accounts and the access log (`signIn`, `signOut`,
 * `requireRole`, `logAccess`, `authorize`, the account operations and `readAccessLog`). The
 * operations of Bolt 13 (changes, approval and promotion) answer `NOT_IMPLEMENTED` until it lands.
 */
export class RulesAccessUnit implements RulesAccess {
  private readonly rules: RulesLibrary;
  private readonly gate: AccessGate;
  private readonly internal: InternalAccess;

  constructor(private readonly deps: RulesAccessDeps) {
    registerRulesAccessLabels();
    this.internal =
      deps.access ??
      new InternalAccess({
        store: new InMemoryAccessStore(deps.now),
        settings: {
          cookieKey: Buffer.from(newSecretToken(), "base64url"),
          signedOutPath: "/internal",
        },
        ...(deps.now ? { now: deps.now } : {}),
      });
    this.gate = deps.gate ?? this.internal.gate;
    this.rules = new RulesLibrary({ store: deps.store, now: deps.now, ...deps.library });
  }

  /** Internal access, for the route handlers, the worker's jobs and tests. */
  get access(): InternalAccess {
    return this.internal;
  }

  /** The label cache and builder, for the worker's start-up warm-up and for tests. */
  get library(): RulesLibrary {
    return this.rules;
  }

  /** Worker start-up: pins the latest label once so the first run does not wait (Q2 A). */
  warmUp(): Promise<void> {
    return this.rules.warmUp();
  }

  pinSnapshot(): Promise<Result<PinnedSnapshot>> {
    return guarded(() => this.rules.pin());
  }

  snapshotAt(input: SnapshotAtInput): Promise<Result<RuleSnapshot>> {
    return operation(Ops.SnapshotAtInput, input, (i) => this.rules.at(i.ruleLibraryVersion));
  }

  grievanceTimelines(
    input: GrievanceTimelinesInput,
  ): Promise<Result<readonly { step: string; days: number }[]>> {
    return operation(Ops.GrievanceTimelinesInput, input, async (i) => {
      const built = await this.rules.at(i.ruleLibraryVersion);
      if (!built.ok) return built;
      const items = built.value.referenceItems as {
        grievanceTimelines?: { step: string; days: number }[];
      };
      return ok(items.grievanceTimelines ?? []);
    });
  }

  exportSnapshotFile(input: ExportSnapshotFileInput): Promise<Result<Uint8Array>> {
    return operation(Ops.ExportSnapshotFileInput, input, async (i) => {
      const allowed = await this.gate.requireRole(i.staffId, ["ops"]);
      if (!allowed.ok) return allowed;
      const stepped = await this.gate.requireStepUp(i.staffId, i.staffSessionId);
      if (!stepped.ok) return stepped;
      const pinned = await this.rules.pin();
      if (!pinned.ok) return pinned;
      // The entry is written first: if it cannot be, nothing is exported (BR11.2).
      const logged = await this.gate.log({
        staffId: i.staffId,
        action: "export",
        targetType: "rule-snapshot",
        targetId: pinned.value.snapshot.ruleLibraryVersion,
        outcome: "allowed",
      });
      if (!logged.ok) return logged;
      return ok(encodeSnapshotFile(pinned.value.snapshot));
    });
  }

  loadSnapshotFile(file: Uint8Array): Promise<Result<RuleSnapshot>> {
    return guarded(async () =>
      file instanceof Uint8Array
        ? decodeSnapshotFile(file)
        : fail("VALIDATION_FAILED", "not a file"),
    );
  }

  listChecks(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return this.list(input, "check");
  }

  listItems(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return this.list(input, "reference-item");
  }

  private list(
    raw: ListInput,
    itemType: "check" | "reference-item",
  ): Promise<Result<Page<Record<string, unknown>>>> {
    return operation(Ops.ListInput, raw, async (i) => {
      const allowed = await this.gate.requireRole(i.staffId, ["ops", "domain-admin"]);
      if (!allowed.ok) return allowed;
      const page = await this.deps.store.listLatest({
        itemType,
        ...(i.after !== undefined ? { after: i.after } : {}),
        limit: i.limit ?? PAGE_SIZE,
      });
      if (!page.ok) return page;
      return ok({
        rows: page.value.rows.map(row),
        ...(page.value.next ? { next: page.value.next } : {}),
      });
    });
  }

  /**
   * W6 steps 1 to 6 for the launch files (Bolt 11): reads the file, builds one change set and stores
   * it as a proposal (BR6.1); nothing is applied. The role check (domain admin) and the C2 route come
   * with Bolt 13; the builder's command reaches this through `loadLaunchData`.
   */
  async importFile(
    bytes: Uint8Array,
    context: ImportContext,
    proposal: { staffId: StaffId; why: string; source: string },
  ): Promise<Result<{ changeId: ChangeId; plan: ImportPlan }> | ImportFailure> {
    const plan = await readImportFile(this.deps.store, bytes, context);
    if (!plan.ok) return plan;
    const proposed = await proposeImport(this.deps.store, {
      plan: plan.value,
      ...proposal,
      now: this.deps.now ? this.deps.now() : new Date(),
    });
    if (!proposed.ok) return proposed;
    return ok({ changeId: proposed.value.changeId, plan: plan.value });
  }

  /** The builder's launch load (BR6.6): see {@link loadLaunchData}. */
  loadLaunchData(input: LaunchLoadInput): Promise<Result<LaunchLoadReport> | ImportFailure> {
    return loadLaunchData(this.deps.store, input);
  }

  // ---- Bolt 12: sign-in, roles and the access log (US10.2) ----

  /**
   * BR9.1 for an identity the provider's callback already verified. The session's cookie value is
   * never returned through C13 (BR12.3): the sign-in route sets it from the same core call.
   */
  signIn(
    input: SignInInput,
  ): Promise<Result<{ staffId: StaffId; staffSessionId: StaffSessionId; roles: StaffRole[] }>> {
    return operation(Ops.SignInInput, input, async (i) => {
      const signedIn = await this.internal.core.signIn(i.verifiedIdentity);
      if (!signedIn.ok) return signedIn;
      const { staffId, staffSessionId, roles } = signedIn.value;
      return ok({ staffId, staffSessionId, roles });
    });
  }

  signOut(input: SignOutInput): Promise<Result<void>> {
    return operation(Ops.SignOutInput, input, (i) => this.internal.core.signOut(i.staffSessionId));
  }

  requireRole(input: RequireRoleInput): Promise<Result<void>> {
    return operation(Ops.RequireRoleInput, input, (i) =>
      this.internal.gate.requireRole(i.staffId, [i.role]),
    );
  }

  logAccess(input: LogAccessInput): Promise<Result<void>> {
    return operation(Ops.LogAccessInput, input, (i) => this.internal.gate.log(i));
  }

  authorize(input: AuthorizeInput): Promise<Result<void>> {
    return operation(Ops.AuthorizeInput, input, (i) => this.internal.gate.authorize(i));
  }

  addAccount(input: AddAccountInput): Promise<Result<{ accountId: StaffId }>> {
    return operation(Ops.AddAccountInput, input, (i) =>
      this.internal.accounts.add(i, {
        displayName: i.displayName,
        issuer: i.issuer,
        subject: i.subject,
        roles: i.roles,
      }),
    );
  }

  setRoles(input: SetRolesInput): Promise<Result<void>> {
    return operation(Ops.SetRolesInput, input, (i) =>
      this.internal.accounts.setRoles(i, i.accountId, i.roles),
    );
  }

  deactivateAccount(input: AccountRefInput): Promise<Result<void>> {
    return operation(Ops.AccountRefInput, input, (i) =>
      this.internal.accounts.deactivate(i, i.accountId),
    );
  }

  activateAccount(input: AccountRefInput): Promise<Result<void>> {
    return operation(Ops.AccountRefInput, input, (i) =>
      this.internal.accounts.activate(i, i.accountId),
    );
  }

  listAccounts(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return operation(Ops.ListInput, input, (i) => this.internal.accounts.list(i, i));
  }

  readAccessLog(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return operation(Ops.ListInput, input, (i) => this.internal.accounts.readLog(i, i));
  }

  // ---- Bolt 13: not built yet; each answers NOT_IMPLEMENTED until its group lands ----
  proposeChange: RulesAccess["proposeChange"] = later;
  approveChange: RulesAccess["approveChange"] = later;
  withdrawChange: RulesAccess["withdrawChange"] = later;
  setCheckLive: RulesAccess["setCheckLive"] = later;
  listChanges: RulesAccess["listChanges"] = later;
  listOverdue: RulesAccess["listOverdue"] = later;
}

/** Builds the rules-access unit (C13). */
export function createRulesAccess(deps: RulesAccessDeps): RulesAccessUnit {
  return new RulesAccessUnit(deps);
}
