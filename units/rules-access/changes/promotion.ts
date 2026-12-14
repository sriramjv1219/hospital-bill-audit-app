import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { CheckId, PromotionId, StaffSessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { ids } from "@/contracts/server/schemas/primitives";
import { allow, isActiveAccount, recordWrite, type Actor, type ChangeDeps } from "./actor";
import { ownProvenance, proposeAndApprove } from "./ownChange";
import { itemRef } from "@/units/rules-access/model/common";
import { canMoveCheck, type CheckState, type ItemEdit } from "@/units/rules-access/model/library";
import { parseLabel } from "@/units/rules-access/library/time";

/** What a promotion is given (C13 SetCheckLiveInput without the caller). */
export interface PromotionInput {
  readonly checkId: string;
  /** Checked here, before anything else, so a missing or malformed one is PROMOTION_REQUIRED (BR4.7). */
  readonly promotionRecordId: unknown;
  /**
   * The library version label the caller read with `promotionBasis` (CN-TQ6; change note CN-45).
   * Compared by number with the version in force inside the library lock.
   */
  readonly expectedVersionInForce: string;
}

/**
 * `setCheckLive` (BR4.7; NFR4.1, NFR7.5, NFR16.1): the one road to `live`. Only test-set-quality's
 * promotion module may import this file (ESLint; TS-9); the C13 facade reaches it through the change
 * service. The caller must be an ops user on the web with a recent second factor; the check must be
 * declared, stored, not retired and not already live, and the promotion record ID must have the shape
 * `prm_` plus 22 characters and never have been used. rules-access does not ask test-set-quality to
 * verify the record (ADR-006).
 *
 * In one transaction under the library lock it records a change of kind `promotion` (source
 * `promotion <ID>`, why `promoted after a recorded pass (<ID>)`), approves it as a self-approval whose
 * reason is that why, sets the check live with the record ID, publishes the version, and writes the
 * promotion record with the ops staff ID, the session and the time of its last second factor.
 *
 * Inside the same lock, before the change is proposed, the version in force is compared with the
 * caller's `expectedVersionInForce` (CN-TQ6; change note CN-45; test-set-quality security-design
 * section 8): an approval committed after the caller's read is refused `LIBRARY_CHANGED`, and one
 * still waiting for the lock waits for this promotion. Nothing is written on a refusal.
 *
 * Errors: PROMOTION_REQUIRED, ROLE_DENIED, STEP_UP_REQUIRED, NOT_FOUND, LIBRARY_BUSY,
 * LIBRARY_CHANGED, VALIDATION_FAILED (the expected version is not a library label).
 */
export async function setCheckLive(
  deps: ChangeDeps,
  actor: Actor,
  input: PromotionInput,
): Promise<Result<{ ruleLibraryVersion: string }>> {
  const record = ids.PromotionId.safeParse(input.promotionRecordId);
  if (!record.success)
    return fail("PROMOTION_REQUIRED", "a promotion record ID of the shape prm_ is required");
  // A promotion is a web action of an ops user with a fresh second factor; no command promotes.
  if (actor.channel !== "web") return fail("PROMOTION_REQUIRED", "promotion is a web action");
  const allowed = await allow(deps, actor, ["ops"], true);
  if (!allowed.ok) return allowed;
  const sessionId = actor.staffSessionId as StaffSessionId;
  const session = await deps.accounts.getSession(sessionId);
  if (!session.ok) return session;
  const secondFactorAt = session.value?.lastSecondFactorAt;
  if (!secondFactorAt) return fail("STEP_UP_REQUIRED", "a recent second factor is needed");
  if (!CHECK_DECLARATIONS.some((d) => d.checkId === input.checkId))
    return fail("NOT_FOUND", "the check is not declared");
  const expected = parseLabel(input.expectedVersionInForce);
  if (!expected) return fail("VALIDATION_FAILED", "the expected version is not a library label");

  const promotionId = record.data as PromotionId;
  const logged = await recordWrite(deps, actor, promotionId);
  if (!logged.ok) return logged;
  const now = deps.now();
  // The step-up check allows a minute of clock skew; the record never shows a step-up after the promotion.
  const steppedUpAt = secondFactorAt <= now.toISOString() ? secondFactorAt : now.toISOString();
  const why = `promoted after a recorded pass (${promotionId})`;
  const source = `promotion ${promotionId}`;

  const published = await deps.store.withLibraryLock(async (tx) => {
    const used = await tx.findPromotion(promotionId);
    if (!used.ok) return used;
    if (used.value) return fail("PROMOTION_REQUIRED", "the promotion record was already used");
    // CN-TQ6: the caller's read and this write cannot be separated by another approval.
    const inForce = await tx.latestVersion();
    if (!inForce.ok) return inForce;
    if (inForce.value?.number !== expected.number)
      return fail("LIBRARY_CHANGED", "the library changed since the promotion was checked");
    const latest = await tx.latestRevisions([{ itemType: "check", itemKey: input.checkId }]);
    if (!latest.ok) return latest;
    const previous = latest.value.get(itemRef("check", input.checkId));
    if (!previous) return fail("PROMOTION_REQUIRED", "the check has no stored row: run the sync");
    const from = previous.ended ? "retired" : (previous.value.state as CheckState);
    if (!canMoveCheck(from, "live", "promotion"))
      return fail("PROMOTION_REQUIRED", `a ${from} check cannot be promoted`);
    const ownerActive = await isActiveAccount(deps, previous.owner);
    if (!ownerActive.ok) return ownerActive;
    const edit: ItemEdit = {
      targetType: "check",
      targetKey: input.checkId,
      operation: "replace",
      beforeRevision: previous.revision,
      after: {
        state: "live",
        thresholds: previous.value.thresholds ?? {},
        promotionRecordId: promotionId,
        ...ownProvenance(previous, {
          source,
          staffId: actor.staffId,
          now,
          ownerActive: ownerActive.value,
        }),
      },
    };
    return proposeAndApprove(
      tx,
      {
        kind: "promotion",
        edits: [edit],
        why,
        source,
        staffId: actor.staffId,
        now,
      },
      { allowLive: true, declarationSync: false },
      {
        afterApply: async (inner, change, version) => {
          const written = await inner.insertPromotion({
            promotionId,
            checkId: input.checkId as CheckId,
            changeId: change.changeId,
            libraryVersion: version.number,
            staffId: actor.staffId,
            staffSessionId: sessionId,
            steppedUpAt,
            promotedAt: version.publishedAt,
          });
          return written.ok ? okVoid() : written;
        },
      },
    );
  });
  if (!published.ok) return published;
  log("library.check.promoted", {
    changeId: published.value.changeId,
    changeKind: "promotion",
    checkId: input.checkId,
  });
  return ok({ ruleLibraryVersion: published.value.label });
}
