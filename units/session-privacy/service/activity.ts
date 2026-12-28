// `touchActivity` (C7; W8; BR5.1, BR5.2; CN-SP9; code-generation Step 20). The route boundary calls
// it for every route that counts as activity, before the call; `POST /session/keep-alive` is one.
// In one conditional write `lastActivityAt` moves to now, and the store clears the warning time and
// the sweep's skip mark with it. A session that is not ACTIVE answers SESSION_INVALID.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  guarded,
  isActive,
  storeCall,
  type ServiceContext,
} from "@/units/session-privacy/service/context";
import { writeWithRedecide } from "@/units/session-privacy/store/store";

/** `touchActivity` (W8). */
export function touchActivity(
  context: ServiceContext,
  raw: SessionId,
  deadline?: Deadline,
): Promise<Result<void>> {
  return guarded(ids.SessionId, raw, (sessionId) =>
    writeWithRedecide(
      context.store,
      sessionId,
      (view) =>
        isActive(view)
          ? { write: { lastActivityAt: context.clock.now() }, then: undefined }
          : { answer: fail("SESSION_INVALID", "session missing or ended") },
      storeCall(deadline),
    ).then((result) => (result.ok ? ok(undefined) : result)),
  );
}
