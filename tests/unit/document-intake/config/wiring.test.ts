// The C8 wiring switch and the dev and E2E profile in the contracts container (code-generation
// Steps 18, 50 and 64; Q2, Q3): the unit is the only wiring; the stand-in was deleted in Step 64.
import type { RuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { createContainer, StartupRefused } from "@/contracts/standins/container";
import { IntakeService, readIntakeWiring } from "@/units/document-intake";
import { okRun, sha256, syntheticFile } from "../uploads/harness";
import { FakeTransport } from "../render/fakeRenderer";
import { openSession, testContainer } from "../../contracts/harness/standIns";

describe("DOCUMENT_INTAKE_WIRING", () => {
  it("defaults to the unit", () => {
    expect(readIntakeWiring({})).toEqual({ ok: true, value: "unit" });
    expect(readIntakeWiring({ DOCUMENT_INTAKE_WIRING: "" })).toEqual({
      ok: true,
      value: "unit",
    });
  });

  it("accepts unit and refuses anything else, naming only the variable", () => {
    expect(readIntakeWiring({ DOCUMENT_INTAKE_WIRING: "unit" })).toEqual({
      ok: true,
      value: "unit",
    });
    const bad = readIntakeWiring({ DOCUMENT_INTAKE_WIRING: "SECRET-LOOKING-VALUE" });
    expect(!bad.ok && bad.error.reason).toContain("DOCUMENT_INTAKE_WIRING");
    expect(!bad.ok && bad.error.reason).not.toContain("SECRET-LOOKING-VALUE");
  });
});

describe("the contracts container", () => {
  it("wires the unit by default", async () => {
    const env = await testContainer();
    expect(env.c.documentIntake).toBeInstanceOf(IntakeService);
    expect(env.c.owners["document-intake"]).toBe(env.c.documentIntake);
    await env.cleanup();
  });

  it("refuses to start with the stand-in wiring, which was deleted in Step 64", async () => {
    const config: RuntimeConfig = {
      profile: "test",
      siteOrigin: "http://localhost:3100",
      tmpRoot: "/nonexistent/hbc-wiring-test",
      betaEnabled: false,
    };
    const before = process.env.DOCUMENT_INTAKE_WIRING;
    process.env.DOCUMENT_INTAKE_WIRING = "stand-in";
    try {
      expect(() => createContainer(config)).toThrow(StartupRefused);
    } finally {
      if (before === undefined) delete process.env.DOCUMENT_INTAKE_WIRING;
      else process.env.DOCUMENT_INTAKE_WIRING = before;
    }
    expect(readIntakeWiring({ DOCUMENT_INTAKE_WIRING: "stand-in" }).ok).toBe(false);
  });

  it("wires the unit's dev profile behind the switch, through the family flow", async () => {
    const transport = new FakeTransport((run, request) => okRun(3, "FINAL BILL")(run, request));
    const env = await testContainer({ intakeWiring: "unit", intake: { transport } });
    expect(env.c.documentIntake).toBeInstanceOf(IntakeService);
    expect(env.c.owners["document-intake"]).toBe(env.c.documentIntake);
    const sessionId = await openSession(env.c);
    const di = env.c.documentIntake;
    expect((await di.setBillStage({ sessionId, billStage: "at-discharge" })).ok).toBe(true);
    const file = syntheticFile("pdf", 2_000);
    const announced = await di.announceFile({
      sessionId,
      fileName: "final bill.pdf",
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    if (!announced.ok) throw new Error("announce failed");
    const fileId = announced.value.fileId;
    expect((await di.appendChunk({ sessionId, fileId, offset: 0, bytes: file })).ok).toBe(true);
    expect((await di.completeFile({ sessionId, fileId })).ok).toBe(true);
    const listed = await di.listFiles(sessionId);
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      uploadState: "complete",
      pageCount: 3,
      documentType: "final-bill",
    });
    expect((await di.deleteSessionData(sessionId)).ok).toBe(true);
    await env.cleanup();
  });
});
