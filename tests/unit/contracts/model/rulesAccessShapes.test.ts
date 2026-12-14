// What rules-access (U9, Bolt 11) adds to the contracts unit (change notes CN-13 and CN-14): the shared
// vocabulary, the published content shapes, the declarations, two ID kinds, two typed answers, the
// reshaped C13 inputs and the log events. Synthetic data only.
import { ERROR_REGISTRY, httpStatusFor, messageKeyFor } from "@/contracts/server/errors/registry";
import { ID_KINDS } from "@/contracts/server/ids/kinds";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import {
  clearLogValueValidators,
  filterFields,
  log,
  registerLogValueValidator,
} from "@/contracts/server/log/logger";
import {
  ANALYSIS_SETTING_DECLARATIONS,
  AnalysisSettingDeclaration,
  CHECK_DECLARATIONS,
  CheckDeclaration,
} from "@/contracts/server/declarations/checkDeclarations";
import * as Ops from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  AnalysisSettings,
  CatalogueContent,
  ReferenceItems,
} from "@/contracts/server/schemas/snapshotContent";
import {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_TARGET_TYPES,
  CATEGORIES,
  REFERENCE_LISTS,
  SNAPSHOT_LIST_NAMES,
} from "@/contracts/server/vocabulary/vocabulary";
import { newId } from "@/contracts/server/ids/newId";
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { CHECK_DEFINITIONS } from "@/units/bill-analysis/checks/definitions";
import * as BillModel from "@/units/bill-analysis/model/billModel";
import * as BillSnapshot from "@/units/bill-analysis/model/snapshotContent";
import { DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";
import { captureLogs } from "../harness/logCapture";

describe("the shared vocabulary moved to contracts without a change of meaning (CN-13)", () => {
  it("bill-analysis re-exports the very same lists and shapes", () => {
    expect(BillModel.CATEGORIES).toBe(CATEGORIES);
    expect(CATEGORIES).toHaveLength(21);
    expect(BillSnapshot.CatalogueContent).toBe(CatalogueContent);
    expect(BillSnapshot.ReferenceItems).toBe(ReferenceItems);
    expect(DEFAULT_ANALYSIS_SETTINGS).toEqual(AnalysisSettings.parse({}));
  });

  it("names the stored lists, the snapshot lists, the access-log actions and target types", () => {
    // 12, plus the two clinical term lists of change note CN-31.
    expect(REFERENCE_LISTS).toHaveLength(14);
    expect(REFERENCE_LISTS).toEqual(expect.arrayContaining(["procedure-term", "diagnosis-term"]));
    expect(SNAPSHOT_LIST_NAMES).toContain("irdai-lists");
    expect(SNAPSHOT_LIST_NAMES).not.toContain("irdai-list-ii");
    // test-set-quality (CN-42) added the action `download` and four target types.
    expect(ACCESS_LOG_ACTIONS).toHaveLength(14);
    expect(ACCESS_LOG_TARGET_TYPES).toHaveLength(15);
  });
});

describe("the published reference lists (ReferenceItems)", () => {
  const base = {
    schemaVersion: 1,
    analysisSettings: {},
    categories: [...CATEGORIES],
    nppaCeilings: {},
    deviceCaps: {},
    gstRates: {},
    irdaiLists: { II: [], III: [], IV: [] },
    itemProfileRestrictions: {},
    typicalConsumableQuantities: {},
  };

  it("gains the optional procedure and diagnosis term lists of strict terms (CN-31)", () => {
    const term = { key: "appendectomy", name: "Appendectomy", synonyms: ["appendicectomy"] };
    expect(
      ReferenceItems.safeParse({ ...base, procedureTerms: [term], diagnosisTerms: [term] }).success,
    ).toBe(true);
    expect(
      ReferenceItems.safeParse({ ...base, procedureTerms: [{ ...term, extra: 1 }] }).success,
    ).toBe(false);
    expect(
      ReferenceItems.safeParse({
        ...base,
        diagnosisTerms: [{ ...term, synonyms: Array(101).fill("x") }],
      }).success,
    ).toBe(false);
    expect(ReferenceItems.safeParse({ ...base, procedureTerms: [{ key: "k" }] }).success).toBe(
      false,
    );
  });

  it("gains the optional grievance timelines and still refuses unlisted fields", () => {
    expect(ReferenceItems.safeParse(base).success).toBe(true);
    expect(
      ReferenceItems.safeParse({ ...base, grievanceTimelines: [{ step: "billing-desk", days: 7 }] })
        .success,
    ).toBe(true);
    expect(
      ReferenceItems.safeParse({ ...base, grievanceTimelines: [{ step: "billing-desk", days: 0 }] })
        .success,
    ).toBe(false);
    expect(
      ReferenceItems.safeParse({
        ...base,
        grievanceTimelines: [{ step: "billing-desk", days: 7, x: 1 }],
      }).success,
    ).toBe(false);
    // The step is one of the six ladder keys (CN-21, R-26): an insurer step is refused.
    for (const step of ["Hospital", "insurer-grievance-cell", "insurance-ombudsman", "tpa"]) {
      expect(
        ReferenceItems.safeParse({ ...base, grievanceTimelines: [{ step, days: 7 }] }).success,
      ).toBe(false);
    }
    expect(ReferenceItems.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe("the check and analysis-setting declarations", () => {
  it("name exactly the checks bill-analysis builds, with their families (drift guard)", () => {
    expect(CHECK_DECLARATIONS.map((d) => d.checkId)).toEqual(CHECK_IDS);
    for (const declaration of CHECK_DECLARATIONS) {
      expect(CheckDeclaration.safeParse(declaration).success).toBe(true);
      const definition = CHECK_DEFINITIONS.find(
        (d) => `chk_${d.checkId.toLowerCase()}` === declaration.checkId,
      );
      expect(definition?.family).toBe(declaration.family);
    }
    expect(new Set(CHECK_DECLARATIONS.map((d) => d.name)).size).toBe(33);
  });

  it("declare every scalar analysis setting with its range and starting value", () => {
    const declared = new Set(ANALYSIS_SETTING_DECLARATIONS.map((d) => d.key));
    const scalar = Object.keys(AnalysisSettings.shape).filter((k) => k !== "gstOnCeilingPrices");
    expect([...declared].sort()).toEqual(scalar.sort());
    for (const d of ANALYSIS_SETTING_DECLARATIONS) {
      expect(AnalysisSettingDeclaration.safeParse(d).success).toBe(true);
      if (d.startingValue !== undefined) {
        expect(AnalysisSettings.safeParse({ [d.key]: d.startingValue }).success).toBe(true);
        expect(DEFAULT_ANALYSIS_SETTINGS[d.key as keyof AnalysisSettings]).toBe(d.startingValue);
      }
      if (d.max !== undefined && d.type !== "text") {
        expect(AnalysisSettings.safeParse({ [d.key]: d.max + 1 }).success).toBe(false);
      }
    }
  });

  it("refuse an unknown field and a malformed check ID", () => {
    expect(CheckDeclaration.safeParse({ ...CHECK_DECLARATIONS[0], extra: 1 }).success).toBe(false);
    expect(
      CheckDeclaration.safeParse({ ...CHECK_DECLARATIONS[0], checkId: "CAL-01" }).success,
    ).toBe(false);
  });
});

describe("two ID kinds and two typed answers", () => {
  it("StaffSessionId (sts_) and AccessLogId (alg_) are random, not session-scoped and distinct from every other kind", () => {
    expect(ID_KINDS.StaffSessionId).toMatchObject({
      prefix: "sts_",
      formation: "random",
      sessionScoped: false,
    });
    expect(ID_KINDS.AccessLogId).toMatchObject({
      prefix: "alg_",
      formation: "random",
      sessionScoped: false,
    });
    expect(ids.StaffSessionId.safeParse(newId("StaffSessionId")).success).toBe(true);
    expect(ids.StaffSessionId.safeParse(newId("AccessLogId")).success).toBe(false);
    expect(ids.AccessLogId.safeParse(newId("StaffSessionId")).success).toBe(false);
  });

  it("LIBRARY_BUSY (409) and STEP_UP_REQUIRED (401) reach a browser with their own message", () => {
    expect(httpStatusFor(ERROR_REGISTRY.LIBRARY_BUSY)).toBe(409);
    expect(httpStatusFor(ERROR_REGISTRY.STEP_UP_REQUIRED)).toBe(401);
    expect(messageKeyFor("LIBRARY_BUSY")).toBe("error.library-busy");
    expect(messageKeyFor("STEP_UP_REQUIRED")).toBe("error.step-up-required");
  });
});

describe("the reshaped C13 inputs", () => {
  const edit = {
    targetType: "labelling-settings",
    targetKey: "settings",
    operation: "add",
    after: { a: 1 },
  } as const;
  const base = { staffId: newId("StaffId"), edits: [edit], why: "w", source: "s" };

  it("proposeChange takes a change set of 1 to 50,000 edits", () => {
    expect(Ops.ProposeChangeInput.safeParse(base).success).toBe(true);
    expect(Ops.ProposeChangeInput.safeParse({ ...base, edits: [] }).success).toBe(false);
    expect(
      Ops.ProposeChangeInput.safeParse({ ...base, edits: Array(50_001).fill(edit) }).success,
    ).toBe(false);
    expect(Ops.ProposeChangeInput.safeParse({ ...base, target: "x" }).success).toBe(false);
    expect(Ops.ProposeChangeInput.safeParse({ ...base, kind: "mystery" }).success).toBe(false);
  });

  it("approveChange takes an optional self-approval reason of 1 to 300 characters", () => {
    const input = { staffId: newId("StaffId"), changeId: newId("ChangeId") };
    expect(Ops.ApproveChangeInput.safeParse(input).success).toBe(true);
    expect(
      Ops.ApproveChangeInput.safeParse({ ...input, selfApprovalReason: "launch tidy-up" }).success,
    ).toBe(true);
    expect(
      Ops.ApproveChangeInput.safeParse({ ...input, selfApprovalReason: "x".repeat(301) }).success,
    ).toBe(false);
  });

  it("setCheckLive takes the ops staff ID with the promotion record; logAccess takes the outcome and fixed lists", () => {
    expect(
      Ops.SetCheckLiveInput.safeParse({
        staffId: newId("StaffId"),
        checkId: "chk_cal-01",
        promotionRecordId: newId("PromotionId"),
        expectedVersionInForce: "14.2026-04-01",
      }).success,
    ).toBe(true);
    // CN-TQ6 (CN-45): the version the caller read is required.
    expect(
      Ops.SetCheckLiveInput.safeParse({
        staffId: newId("StaffId"),
        checkId: "chk_cal-01",
        promotionRecordId: newId("PromotionId"),
      }).success,
    ).toBe(false);
    expect(
      Ops.SetCheckLiveInput.safeParse({
        checkId: "chk_cal-01",
        promotionRecordId: newId("PromotionId"),
      }).success,
    ).toBe(false);
    const entry = {
      staffId: newId("StaffId"),
      action: "read",
      targetType: "test-bill",
      targetId: newId("TestBillId"),
      outcome: "allowed",
    };
    expect(Ops.LogAccessInput.safeParse(entry).success).toBe(true);
    expect(Ops.LogAccessInput.safeParse({ ...entry, action: "free text" }).success).toBe(false);
    expect(Ops.LogAccessInput.safeParse({ ...entry, outcome: "maybe" }).success).toBe(false);
    expect(
      Ops.AuthorizeInput.safeParse({
        staffId: newId("StaffId"),
        roles: ["ops"],
        action: "read",
        targetType: "test-bill",
      }).success,
    ).toBe(true);
    expect(
      Ops.AuthorizeInput.safeParse({
        staffId: newId("StaffId"),
        roles: [],
        action: "read",
        targetType: "test-bill",
      }).success,
    ).toBe(false);
  });

  it("signIn takes a verified identity marked strong or not", () => {
    const identity = {
      issuer: "https://idp.invalid",
      subject: "synthetic-subject",
      strongSignIn: true,
    };
    expect(Ops.SignInInput.safeParse({ verifiedIdentity: identity }).success).toBe(true);
    expect(
      Ops.SignInInput.safeParse({ verifiedIdentity: { ...identity, strongSignIn: "yes" } }).success,
    ).toBe(false);
    expect(
      Ops.SignInInput.safeParse({ verifiedIdentity: { ...identity, password: "x" } }).success,
    ).toBe(false);
  });

  it("list inputs are at most 200 rows", () => {
    expect(Ops.ListInput.safeParse({ staffId: newId("StaffId"), limit: 200 }).success).toBe(true);
    expect(Ops.ListInput.safeParse({ staffId: newId("StaffId"), limit: 201 }).success).toBe(false);
  });
});

describe("the log events and the change-kind label (NFR18.4)", () => {
  it("lists the 23 rules-access events (CN-15 added accesslog.entry and auth.sign-out; CN-16 four more)", () => {
    for (const event of [
      "library.pin",
      "library.pin.fallback",
      "library.build",
      "library.change.stale",
      "library.import",
      "library.sync",
      "auth.step-up",
      "accesslog.write.failed",
      "store.call.failed",
      "accesslog.entry",
      "auth.sign-out",
      "library.change.withdrawn",
      "library.check.switched",
      "library.check.promoted",
      "auth.account.anonymised",
    ] as const) {
      expect(LOG_EVENTS[event]).toBeDefined();
    }
    expect(
      Object.keys(LOG_EVENTS).filter((e) => /^(library|auth|accesslog|store)\./.test(e)),
    ).toHaveLength(23);
  });

  it("keeps changeKind only once its check is registered, and only for values that check accepts", () => {
    clearLogValueValidators();
    expect(filterFields({ changeKind: "import" })).toEqual({});
    registerLogValueValidator("rules-access", "changeKind", (value) =>
      ["edit", "import"].includes(value),
    );
    expect(filterFields({ changeKind: "import" })).toEqual({ changeKind: "import" });
    expect(filterFields({ changeKind: "free text from a person" })).toEqual({});
    clearLogValueValidators();
  });

  it("writes a rules-access event with allow-listed fields only", () => {
    const logs = captureLogs();
    try {
      log("library.pin", { ruleLibraryVersion: "8.2026-12-02", durationMs: 12 });
      log("library.build", {
        ruleLibraryVersion: "8.2026-12-02",
        count: 108,
        source: "CANARY",
      } as never);
      const lines = logs.lines();
      expect(lines[0]).toMatchObject({
        event: "library.pin",
        ruleLibraryVersion: "8.2026-12-02",
        durationMs: 12,
      });
      expect(logs.raw()).not.toContain("CANARY");
    } finally {
      logs.stop();
    }
  });
});
