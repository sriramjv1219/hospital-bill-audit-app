// The recorded reader outputs keyed by the cut pages (document-intake code-generation Step 50): since
// the unit became the container's default, bill-analysis reads the one-page parts the renderer cuts
// from the two synthetic skeleton fixtures, not the fixtures' own bytes. The recordings carry the
// parts' SHA-256 as keys; this checks, with the real renderer in both forms, that the cut of each
// fixture is still exactly that part, so the keys cannot drift from the renderer. The same holds for
// the synthetic 7-page bill sent without page 3 (the Bolt 29 demo), made here by the fixture script.
// Synthetic only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import {
  FAILING_PART_SHA256,
  MISSING_PAGE_BILL_PART_SHA256,
  MISSING_PAGE_BILL_PRINTED,
  READABLE_PART_SHA256,
} from "@/units/bill-analysis/reading/recordings";
import { textPdf } from "@/scripts/document-intake/make-fixtures";
import { createDocumentIntake } from "@/units/document-intake";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { describeForms } from "./intakeHarness";

jest.setTimeout(300_000);

const SESSION = `ses_${"K".repeat(22)}` as SessionId;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describeForms("recording keys of the cut skeleton fixtures", (form) => {
  async function partHashes(name: string | Uint8Array): Promise<string[]> {
    const file =
      typeof name === "string"
        ? new Uint8Array(readFileSync(path.join("tests", "fixtures", "synthetic", name)))
        : name;
    const { service } = createDocumentIntake({
      bytes: new InMemoryByteStore(),
      transport: form.transport(),
    });
    await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
    const announced = await service.announceFile({
      sessionId: SESSION,
      fileName: "bill.pdf",
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    if (!announced.ok) throw new Error(announced.error.code);
    const fileId = announced.value.fileId;
    expect(
      (await service.appendChunk({ sessionId: SESSION, fileId, offset: 0, bytes: file })).ok,
    ).toBe(true);
    expect((await service.completeFile({ sessionId: SESSION, fileId })).ok).toBe(true);
    const pages = await service.pagesToProcess(SESSION);
    if (!pages.ok) throw new Error(pages.error.code);
    const hashes: string[] = [];
    for (const page of pages.value) {
      const image = await service.pageImage({ sessionId: SESSION, pageId: page.pageId });
      if (!image.ok) throw new Error(image.error.code);
      hashes.push(sha256(image.value));
    }
    return hashes;
  }

  it("cuts the readable fixture into the one part its recording is keyed by", async () => {
    expect(await partHashes("skeleton-bill.pdf")).toEqual([READABLE_PART_SHA256]);
  });

  it("cuts the fixture marked to fail into the one part its recording is keyed by", async () => {
    expect(await partHashes("skeleton-bill-fail.pdf")).toEqual([FAILING_PART_SHA256]);
  });

  it("cuts the synthetic 7-page bill sent without page 3 into the six parts its recordings name", async () => {
    const bill = textPdf(MISSING_PAGE_BILL_PRINTED.length, {
      order: MISSING_PAGE_BILL_PRINTED,
      total: 7,
    });
    expect(await partHashes(bill)).toEqual(MISSING_PAGE_BILL_PART_SHA256);
  });
});
