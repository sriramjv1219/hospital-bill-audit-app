// CN-IU11: the closed list of sign-in failure reasons and the address a failed callback uses.
import {
  SIGN_IN_FAILURE_REASONS,
  signInFailureLocation,
  signInReasonOf,
} from "@/contracts/shared/auth/signInReasons";
import { hasText } from "@/text/catalogue";

describe("sign-in failure reasons", () => {
  it("is a closed list with text for each code", () => {
    expect(SIGN_IN_FAILURE_REASONS).toEqual(["failed", "second-step"]);
    for (const reason of SIGN_IN_FAILURE_REASONS) {
      expect(hasText(`internal.sign-in.${reason}`)).toBe(true);
    }
  });

  it("builds the sign-in address with the reason only", () => {
    expect(signInFailureLocation("failed")).toBe("/internal/sign-in?reason=failed");
    expect(signInFailureLocation("second-step")).toBe("/internal/sign-in?reason=second-step");
  });

  it("reads only listed values", () => {
    expect(signInReasonOf("second-step")).toBe("second-step");
    expect(signInReasonOf("failed")).toBe("failed");
    for (const bad of ["", "Failed", "x", undefined, 3, ["failed"]]) {
      expect(signInReasonOf(bad)).toBeUndefined();
    }
  });
});
