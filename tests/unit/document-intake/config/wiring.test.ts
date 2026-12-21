// The C8 wiring switch and the dev and E2E profile in the contracts container (code-generation
// Step 18; Q2, Q3): the stand-in stays the default until Step 24.
import { DocumentIntakeStandIn } from "@/contracts/standins/documentIntake";
import { IntakeService, readIntakeWiring } from "@/units/document-intake";
import { okRun, sha256, syntheticFile } from "../uploads/harness";
import { FakeTransport } from "../render/fakeRenderer";
import { openSession, testContainer } from "../../contracts/harness/standIns";

describe("DOCUMENT_INTAKE_WIRING", () => {
  it("defaults to the stand-in", () => {
    expect(readIntakeWiring({})).toEqual({ ok: true, value: "stand-in" });
    expect(readIntakeWiring({ DOCUMENT_INTAKE_WIRING: "" })).toEqual({
      ok: true,
      value: "stand-in",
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
  it("wires the stand-in by default", async () => {
    const env = await testContainer();
    expect(env.c.documentIntake).toBeInstanceOf(DocumentIntakeStandIn);
    await env.cleanup();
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
