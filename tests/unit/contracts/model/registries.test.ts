// Step 6: the session-keyed entity registry, the deletion list and the stand-in list
// (BR5.1 to BR5.3, BR5.8).
import {
  SESSION_KEYED_ENTITIES,
  deletionList,
  entitiesOwnedBy,
} from "@/contracts/server/registry/sessionKeyed";
import { STAND_INS } from "@/contracts/server/registry/standIns";
import { checkWiring, type WiredOwners } from "@/contracts/server/registry/wiring";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { okVoid } from "@/contracts/server/errors/result";

function owner(entities: string[]): SessionDataOwner {
  return {
    deleteSessionData: async () => ({ ok: true, value: { deleted: true } }),
    listSessionKeyedEntities: () => entities,
  };
}

function fullWiring(): WiredOwners {
  return {
    "document-intake": owner(["UploadedFile", "DocumentChecklist"]),
    "bill-analysis": owner(["ExtractionResult", "Case", "CheckRun"]),
    "case-processing": owner(["ProcessingJob"]),
    "findings-report": owner(["Finding", "ReportContent"]),
    "feedback-insights": owner(["FindingRating", "PlanAnswer", "InterestClickFlag"]),
  };
}

describe("session-keyed entity registry", () => {
  it("has 12 unique entities", () => {
    const names = SESSION_KEYED_ENTITIES.map((e) => e.entity);
    expect(names).toHaveLength(12);
    expect(new Set(names).size).toBe(12);
  });

  it("is frozen so it cannot be changed at runtime", () => {
    expect(Object.isFrozen(SESSION_KEYED_ENTITIES)).toBe(true);
  });

  it("leaves out entities with no session link", () => {
    const names = SESSION_KEYED_ENTITIES.map((e) => e.entity);
    expect(names).not.toContain("StoredCaseRecord");
    expect(names).not.toContain("InsuranceInterestTotal");
  });

  it("derives the deletion list: exactly the five owners other than session-privacy (BR5.2)", () => {
    expect(deletionList()).toEqual([
      "document-intake",
      "bill-analysis",
      "case-processing",
      "findings-report",
      "feedback-insights",
    ]);
  });

  it("lists each owner's entities", () => {
    expect(entitiesOwnedBy("bill-analysis")).toEqual(["ExtractionResult", "Case", "CheckRun"]);
    expect(entitiesOwnedBy("session-privacy")).toEqual(["Session"]);
  });
});

describe("wiring check (BR5.3, BR5.8)", () => {
  it("passes when every owner is wired with its registry entries, in any order", () => {
    const wiring = fullWiring();
    wiring["bill-analysis"] = owner(["CheckRun", "Case", "ExtractionResult"]);
    expect(checkWiring(wiring)).toEqual(okVoid());
  });

  it("fails when a registry owner is not wired", () => {
    const wiring = fullWiring();
    delete wiring["feedback-insights"];
    const result = checkWiring(wiring);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).toContain("feedback-insights");
  });

  it("fails when an owner leaves out one of its entities", () => {
    const wiring = fullWiring();
    wiring["document-intake"] = owner(["UploadedFile"]);
    expect(checkWiring(wiring).ok).toBe(false);
  });

  it("fails when an owner declares an entity the registry does not give it", () => {
    const wiring = fullWiring();
    wiring["case-processing"] = owner(["ProcessingJob", "Finding"]);
    expect(checkWiring(wiring).ok).toBe(false);
  });
});

describe("stand-in list", () => {
  it("has the six stand-ins left once bill-analysis replaced its own (Bolt 2)", () => {
    expect(STAND_INS.map((s) => s.standsInFor)).toEqual([
      "session-privacy",
      "document-intake",
      "case-processing",
      "findings-report",
      "family-ui",
      "feedback-insights",
    ]);
    expect(STAND_INS.find((s) => s.standsInFor === "feedback-insights")?.holdsSessionData).toBe(
      false,
    );
  });
});
