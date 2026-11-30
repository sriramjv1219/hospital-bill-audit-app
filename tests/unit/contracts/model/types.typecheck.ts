// Step 6: type-level tests, checked by `npm run typecheck` (tsc), not by Jest.
// Each `@ts-expect-error` line must fail to compile; if it ever compiles, tsc reports
// the directive as unused and the type check fails (BR1.2, BR3.1).
import type { ErrorCode, FindingId, LineId, Result } from "@/contracts/types";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";

declare function takesFinding(id: FindingId): void;
declare function takesErrorCode(code: ErrorCode): void;

const lineId: LineId = newId("LineId");
const findingId: FindingId = newId("FindingId");

takesFinding(findingId);
// @ts-expect-error a LineId is not accepted where a FindingId is expected (BR3.1)
takesFinding(lineId);
// @ts-expect-error a plain string is not a typed ID
takesFinding("fnd_AAAAAAAAAAAAAAAAAAAAAA");

takesErrorCode("NOT_FOUND");
// @ts-expect-error an unknown error code does not compile (BR1.2)
takesErrorCode("SOMETHING_NEW");
// @ts-expect-error fail() takes registry codes only
fail("NOT_A_CODE", "reason");

// @ts-expect-error newId cannot mint a named CheckId
newId("CheckId");

export const typeLevelResult: Result<number> = {
  ok: false,
  error: { code: "INTERNAL", reason: "x" },
};
