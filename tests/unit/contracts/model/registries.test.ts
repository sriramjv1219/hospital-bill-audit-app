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
    "document-intake": owner([
      "UploadedFile",
      "UploadedDocument",
      "IntakeRateCount",
      "DocumentChecklist",
    ]),
    "bill-analysis": owner(["ExtractionResult", "Case", "CheckRun"]),
    "case-processing": owner(["ProcessingJob", "SessionProcessing", "ProcessingRateCount"]),
    "findings-report": owner(["Finding", "ReportRevision", "FirstLookSummary"]),
    "feedback-insights": owner([
      "FindingRating",
      "PlanAnswer",
      "InterestClickFlag",
      "RecordWriteToken",
      "FeedbackRateCount",
    ]),
  };
}

describe("session-keyed entity registry", () => {
  it("has 20 unique entities (session-privacy added SessionRateCount)", () => {
    const names = SESSION_KEYED_ENTITIES.map((e) => e.entity);
    expect(names).toHaveLength(20);
    expect(new Set(names).size).toBe(20);
  });

  it("lists document-intake's four entities, the checklist row last (document-intake Step 51)", () => {
    expect(entitiesOwnedBy("document-intake")).toEqual([
      "UploadedFile",
      "UploadedDocument",
      "IntakeRateCount",
      "DocumentChecklist",
    ]);
  });

  it("lists exactly the five feedback-insights entities, with no children (BR4.3, CN-25)", () => {
    const mine = SESSION_KEYED_ENTITIES.filter((e) => e.ownerUnit === "feedback-insights");
    expect(mine.map((e) => [e.entity, [...e.children]])).toEqual([
      ["FindingRating", []],
      ["PlanAnswer", []],
      ["InterestClickFlag", []],
      ["RecordWriteToken", []],
      ["FeedbackRateCount", []],
    ]);
    expect(entitiesOwnedBy("feedback-insights")).toHaveLength(5);
  });

  it("lists findings-report's six entities with their owner (CN-19, BR14.3)", () => {
    const mine = SESSION_KEYED_ENTITIES.filter((e) => e.ownerUnit === "findings-report");
    expect(mine.map((e) => [e.entity, [...e.children]])).toEqual([
      ["Finding", ["FindingMark"]],
      ["ReportRevision", ["ReportBillDetails", "WithheldFinding"]],
      ["FirstLookSummary", []],
    ]);
    expect(mine.flatMap((e) => [e.entity, ...e.children])).toHaveLength(6);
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
    expect(entitiesOwnedBy("session-privacy")).toEqual(["SessionRateCount", "Session"]);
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
    wiring["case-processing"] = owner([
      "ProcessingJob",
      "SessionProcessing",
      "ProcessingRateCount",
      "Finding",
    ]);
    expect(checkWiring(wiring).ok).toBe(false);
  });
});

describe("stand-in list", () => {
  it("has the two stand-ins left once bill-analysis (Bolt 2), feedback-insights (Bolt 22), case-processing (Bolt 31), session-privacy and family-ui replaced theirs", () => {
    expect(STAND_INS.map((s) => s.standsInFor)).toEqual(["document-intake", "findings-report"]);
    expect(STAND_INS.some((s) => s.standsInFor === "family-ui")).toBe(false);
    expect(STAND_INS.some((s) => s.standsInFor === "feedback-insights")).toBe(false);
    expect(STAND_INS.some((s) => s.standsInFor === "case-processing")).toBe(false);
    expect(STAND_INS.some((s) => s.standsInFor === "session-privacy")).toBe(false);
  });
});
