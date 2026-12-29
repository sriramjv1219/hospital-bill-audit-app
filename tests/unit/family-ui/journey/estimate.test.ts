// family-ui code generation Step 26 (BR5.2, BR5.3; US3.9; S9): the progress estimate.
import { estimateLine, remainingMinutes, targetMinutes } from "@/units/family-ui/journey/estimate";

const MINUTE = 60_000;

describe("targetMinutes", () => {
  it("is 5 for a PDF, 10 for photos or when the tab does not know, 15 once the first look is ready", () => {
    expect(targetMinutes({ firstLookReady: false, photoSent: false })).toBe(5);
    expect(targetMinutes({ firstLookReady: false, photoSent: true })).toBe(10);
    expect(targetMinutes({ firstLookReady: false })).toBe(10);
    expect(targetMinutes({ firstLookReady: true, photoSent: false })).toBe(15);
  });
});

describe("remainingMinutes", () => {
  it("rounds the minutes left up and goes to 0 or below once the target passes", () => {
    expect(remainingMinutes(5, 0, 0)).toBe(5);
    expect(remainingMinutes(5, 0, 1)).toBe(5);
    expect(remainingMinutes(5, 0, MINUTE)).toBe(4);
    expect(remainingMinutes(5, 0, 5 * MINUTE)).toBe(0);
    expect(remainingMinutes(5, 0, 7 * MINUTE)).toBeLessThan(0);
    expect(remainingMinutes(5, 2_000, 0)).toBe(5);
  });
});

describe("estimateLine", () => {
  it("shows the minutes left (happy path)", () => {
    expect(
      estimateLine({ firstLookReady: false, photoSent: false, tooLong: false }, 0, MINUTE),
    ).toEqual({
      kind: "minutes",
      minutes: 4,
    });
  });

  it("shows 'Taking longer than usual' once the target has passed", () => {
    expect(
      estimateLine({ firstLookReady: false, photoSent: false, tooLong: false }, 0, 5 * MINUTE),
    ).toEqual({
      kind: "longer",
    });
  });

  it("shows 'Taking longer than usual' when the server says so, whatever the count", () => {
    expect(estimateLine({ firstLookReady: true, tooLong: true }, 0, 0)).toEqual({ kind: "longer" });
  });
});
