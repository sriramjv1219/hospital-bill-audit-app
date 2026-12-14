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
  SwitchCheckStateInput,
  SyncDeclarationsInput,
  ProposeChangeInput,
  ApproveChangeInput,
  WithdrawChangeInput,
  SetCheckLiveInput,
  ProposalWarning,
  PromotionBasis,
  PromotionBasisInput,
  CheckAccessInput,
} from "@/contracts/types/interfaces/units";
import type { ChangeId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import * as Ops from "@/contracts/server/schemas/operations";
import { guarded, operation } from "@/units/rules-access/boundary";
import type { AccessGate } from "@/units/rules-access/accessGate";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import type {
  ImportContext,
  ImportFailure,
  ImportPlan,
} from "@/units/rules-access/import/launchImport";
import type { LaunchLoadInput, LaunchLoadReport } from "@/units/rules-access/import/launchLoad";
import { RulesLibrary, type RulesLibraryDeps } from "@/units/rules-access/library/rulesLibrary";
import { decodeSnapshotFile, encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { registerRulesAccessLabels } from "@/units/rules-access/telemetry/events";
import type { RulesAccessStore } from "@/units/rules-access/store/store";
import type { StoredRevision } from "@/units/rules-access/model/library";
import { ChangeService } from "@/units/rules-access/changes/service";
import { formatLabel, istDay, parseLabel } from "@/units/rules-access/library/time";
import type { Actor } from "@/units/rules-access/changes/actor";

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

/** A web caller of a C13 operation. */
function web(input: { staffId: StaffId; staffSessionId?: StaffSessionId }): Actor {
  return {
    channel: "web",
    staffId: input.staffId,
    ...(input.staffSessionId ? { staffSessionId: input.staffSessionId } : {}),
  };
}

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
 * `requireRole`, `logAccess`, `authorize`, the account operations and `readAccessLog`). Bolt 13
 * implements changes, approval, withdrawal, switch now, promotion, the declaration sync, the change
 * and overdue lists, and anonymising an account (`proposeChange`, `approveChange`,
 * `withdrawChange`, `switchCheckState`, `setCheckLive`, `syncDeclarations`, `listChanges`,
 * `listOverdue`, `anonymiseAccount`). No operation answers `NOT_IMPLEMENTED`.
 */
export class RulesAccessUnit implements RulesAccess {
  private readonly rules: RulesLibrary;
  private readonly gate: AccessGate;
  private readonly internal: InternalAccess;
  private readonly changeService: ChangeService;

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
    this.changeService = new ChangeService({
      store: deps.store,
      gate: this.gate,
      accounts: this.internal.store,
      writer: this.internal.writer,
      now: deps.now ?? (() => new Date()),
    });
  }

  /** The change operations, for the builder's commands (command channel) and tests. */
  get changes(): ChangeService {
    return this.changeService;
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
   * W6 steps 1 to 6 for one import file: see {@link ChangeService.importFile}. The named staff member
   * acts on the context's channel; an active domain-admin account is required, and the access-log
   * entry is written before the proposal is stored (BR10.3, BR11.1, BR11.2; review R-01).
   */
  importFile(
    bytes: Uint8Array,
    context: ImportContext,
    proposal: { staffId: StaffId; why: string; source: string },
  ): Promise<Result<{ changeId: ChangeId; plan: ImportPlan }> | ImportFailure> {
    const actor: Actor =
      context.channel === "web"
        ? web({ staffId: proposal.staffId })
        : { channel: "command", staffId: proposal.staffId };
    return guarded(() =>
      this.changeService.importFile(actor, bytes, context, {
        why: proposal.why,
        source: proposal.source,
      }),
    );
  }

  /**
   * The builder's launch load (BR6.6) on the command channel, as `input.staffId`: see
   * {@link ChangeService.launchLoad} (an active account with ops and domain admin; each change logged
   * first; review R-01).
   */
  loadLaunchData(input: LaunchLoadInput): Promise<Result<LaunchLoadReport> | ImportFailure> {
    return guarded(() =>
      this.changeService.launchLoad({ channel: "command", staffId: input.staffId }, input),
    );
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

  anonymiseAccount(input: AccountRefInput): Promise<Result<void>> {
    return operation(Ops.AccountRefInput, input, (i) =>
      this.internal.accounts.anonymise(i, i.accountId),
    );
  }

  // ---- Bolt 13: changes, approval and promotion (US8.1, US8.2, US8.4) ----

  /** W2: see {@link ChangeService.propose}. A refusal for bad edits carries `problems` (BR2.3). */
  proposeChange(
    input: ProposeChangeInput,
  ): Promise<Result<{ changeId: ChangeId; warnings?: ProposalWarning[] }>> {
    return operation(Ops.ProposeChangeInput, input, (i) =>
      this.changeService.propose(web(i), {
        edits: i.edits,
        why: i.why,
        source: i.source,
        ...(i.kind ? { kind: i.kind } : {}),
      }),
    );
  }

  /** W3: see {@link ChangeService.approve}. */
  approveChange(input: ApproveChangeInput): Promise<Result<{ ruleLibraryVersion: string }>> {
    return operation(Ops.ApproveChangeInput, input, (i) =>
      this.changeService.approve(web(i), {
        changeId: i.changeId,
        ...(i.selfApprovalReason ? { selfApprovalReason: i.selfApprovalReason } : {}),
      }),
    );
  }

  /** BR2.6: see {@link ChangeService.withdraw}. */
  withdrawChange(input: WithdrawChangeInput): Promise<Result<void>> {
    return operation(Ops.WithdrawChangeInput, input, (i) =>
      this.changeService.withdraw(web(i), i.changeId),
    );
  }

  /** Switch now (BR4.5, BR4.6; CN-16): see {@link ChangeService.switchState}. */
  switchCheckState(input: SwitchCheckStateInput): Promise<Result<{ ruleLibraryVersion: string }>> {
    return operation(Ops.SwitchCheckStateInput, input, async (i) => {
      const switched = await this.changeService.switchState(web(i), i);
      return switched.ok ? ok({ ruleLibraryVersion: switched.value.ruleLibraryVersion }) : switched;
    });
  }

  /**
   * The promotion route's door (BR4.7). A missing or malformed promotion record ID is
   * `PROMOTION_REQUIRED`, checked before the strict shape, so no other answer hides it.
   */
  setCheckLive(input: SetCheckLiveInput): Promise<Result<{ ruleLibraryVersion: string }>> {
    const record =
      typeof input === "object" && input !== null
        ? (input as { promotionRecordId?: unknown }).promotionRecordId
        : undefined;
    if (
      typeof input === "object" &&
      input !== null &&
      !Ops.SetCheckLiveInput.shape.promotionRecordId.safeParse(record).success
    )
      return guarded(async () =>
        fail("PROMOTION_REQUIRED", "a promotion record ID of the shape prm_ is required"),
      );
    return operation(Ops.SetCheckLiveInput, input, (i) =>
      this.changeService.promote(web(i), {
        checkId: i.checkId,
        promotionRecordId: i.promotionRecordId,
        expectedVersionInForce: i.expectedVersionInForce,
      }),
    );
  }

  /**
   * C13 `promotionBasis` (CN-44; test-set-quality BR8.11, RF1 A): read from the store, never from
   * a pinned snapshot. Versions are compared by number only; a label answers `<number>.<day>` with
   * the IST day its version was published. The check's standing and the last non-promotion version
   * are read before the version in force, so the version in force is never older than either.
   */
  promotionBasis(input: PromotionBasisInput): Promise<Result<PromotionBasis>> {
    return operation(Ops.PromotionBasisInput, input, async (i) => {
      const since = parseLabel(i.sinceVersion);
      if (!since) return fail("NOT_FOUND", "the run's library version is not a library label");
      const check = await this.deps.store.checkState(i.checkId);
      if (!check.ok) return check;
      if (!check.value) return fail("NOT_FOUND", "the check has no stored row");
      const lastEdit = await this.deps.store.latestNonPromotionVersion();
      if (!lastEdit.ok) return lastEdit;
      const latest = await this.deps.store.latestVersion();
      if (!latest.ok) return latest;
      if (!latest.value || !lastEdit.value) return fail("NOT_FOUND", "no library version yet");
      if (since.number > latest.value.number)
        return fail("NOT_FOUND", "the run's library version was never published");
      const label = (v: { number: number; publishedAt: string }) =>
        formatLabel(v.number, istDay(v.publishedAt));
      return ok({
        versionInForce: label(latest.value),
        lastNonPromotionVersion: label(lastEdit.value),
        changedSinceRun: lastEdit.value.number > since.number,
        checkState: check.value.state,
        ...(check.value.promotionRecordId
          ? { promotionRecordId: check.value.promotionRecordId }
          : {}),
      });
    });
  }

  /** C13 `checkAccess` (CN-TQ5, CN-43): `authorize`'s checks with no access-log entry. */
  checkAccess(input: CheckAccessInput): Promise<Result<void>> {
    return operation(Ops.CheckAccessInput, input, (i) => this.internal.gate.checkAccess(i));
  }

  /** The declaration sync (BR4.2, BR4.3; R-21; CN-16). */
  syncDeclarations(
    input: SyncDeclarationsInput,
  ): Promise<
    Result<{ added: number; retired: number; revived: number; ruleLibraryVersion?: string }>
  > {
    return operation(Ops.SyncDeclarationsInput, input, (i) => this.changeService.sync(web(i)));
  }

  listChanges(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return operation(Ops.ListInput, input, (i) => this.changeService.listChanges(web(i), i));
  }

  listOverdue(input: ListInput): Promise<Result<Page<Record<string, unknown>>>> {
    return operation(Ops.ListInput, input, (i) =>
      this.changeService.listOverdue(web(i), i, () => this.inactiveAccounts()),
    );
  }

  /** Every account that is not active, for the overdue list (BR9.6); the account list is small. */
  private async inactiveAccounts(): Promise<Result<readonly StaffId[]>> {
    const out: StaffId[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await this.internal.store.listAccounts({
        ...(after ? { after } : {}),
        limit: PAGE_SIZE,
      });
      if (!page.ok) return page;
      for (const account of page.value.rows) if (!account.active) out.push(account.staffId);
      if (!page.value.next) return ok(out);
      after = page.value.next;
    }
  }
}

/** Builds the rules-access unit (C13). */
export function createRulesAccess(deps: RulesAccessDeps): RulesAccessUnit {
  return new RulesAccessUnit(deps);
}
