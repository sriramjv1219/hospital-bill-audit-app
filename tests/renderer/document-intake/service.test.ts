// The upload operations end to end with the real renderer (code-generation Step 20; S1, S7,
// S12): the in-memory profile and the child-process or container renderer. Synthetic fixtures.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import { createDocumentIntake } from "@/units/document-intake";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { describeForms, pdfTexts } from "./intakeHarness";

jest.setTimeout(300_000);

const SESSION = `ses_${"V".repeat(22)}` as SessionId;
const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(path.join("tests", "fixtures", "synthetic", "document-intake", name)),
  );
const FORBIDDEN = ["/JavaScript", "/JS", "/EmbeddedFile", "/OpenAction", "/Launch", "/AA"];

describeForms("uploads through the real renderer", (form) => {
  function intake() {
    const bytes = new InMemoryByteStore();
    const unit = createDocumentIntake({ bytes, transport: form.transport() });
    const service = unit.service;
    const upload = async (file: Uint8Array, fileName: string, groupingKey = "g1") => {
      const announced = await service.announceFile({
        sessionId: SESSION,
        fileName,
        sizeBytes: file.byteLength,
        sha256: createHash("sha256").update(file).digest("hex"),
        mediaType: "application/octet-stream",
        groupingKey,
      });
      if (!announced.ok) throw new Error(`announce: ${announced.error.code}`);
      const fileId = announced.value.fileId;
      for (let offset = 0; offset < file.byteLength; offset += INTAKE_CHUNK_SIZE) {
        const sent = await service.appendChunk({
          sessionId: SESSION,
          fileId,
          offset,
          bytes: file.subarray(offset, offset + INTAKE_CHUNK_SIZE),
        });
        if (!sent.ok) return { fileId, refused: sent.error.code };
      }
      return { fileId, refused: undefined };
    };
    const parts = (fileId: string) =>
      [...bytes.objects.entries()]
        .filter(([k]) => k.includes(`/${fileId}/a`))
        .sort(([a], [b]) => Number(a.split("/p")[1]) - Number(b.split("/p")[1]))
        .map(([, v]) => v);
    const keys = (fileId: string) =>
      [...bytes.objects.keys()].filter((k) => k.includes(`/${fileId}/`));
    return { service, upload, parts, keys };
  }

  it("S1: a 12-page FINAL BILL becomes 12 one-page parts that keep their text, typed final-bill", async () => {
    const { service, upload, parts, keys } = intake();
    await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
    const { fileId } = await upload(fixture("final-bill-12-pages.pdf"), "scan.pdf");
    expect(await service.completeFile({ sessionId: SESSION, fileId })).toEqual({
      ok: true,
      value: undefined,
    });
    const listed = await service.listFiles(SESSION);
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      uploadState: "complete",
      pageCount: 12,
      documentType: "final-bill",
      typeSource: "pdf-words",
    });
    const read = pdfTexts(parts(fileId));
    expect(read).toHaveLength(12);
    expect(read.every((p) => p.pages === 1)).toBe(true);
    expect(read[0].texts[0]).toContain("FINAL BILL");
    expect(keys(fileId).every((k) => k.includes("/a1/"))).toBe(true);
  });

  it("S12: scripts and attachments are gone from the parts; a photo loses its location; HEIC becomes JPEG", async () => {
    const { service, upload, parts } = intake();
    await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
    const pdf = await upload(fixture("active-content-2-pages.pdf"), "a.pdf");
    expect((await service.completeFile({ sessionId: SESSION, fileId: pdf.fileId })).ok).toBe(true);
    for (const part of parts(pdf.fileId)) {
      const text = Buffer.from(part).toString("latin1");
      for (const key of FORBIDDEN)
        expect(text.includes(`${key} `) || text.includes(`${key}(`)).toBe(false);
    }
    const located = await upload(fixture("photo-location.jpg"), "IMG_1.jpg", "cam");
    expect((await service.completeFile({ sessionId: SESSION, fileId: located.fileId })).ok).toBe(
      true,
    );
    const [photoPart] = parts(located.fileId);
    expect(Buffer.from(photoPart).includes(Buffer.from("Exif\0\0", "latin1"))).toBe(false);
    const heic = await upload(fixture("photo-synthetic.heic"), "IMG_2.heic", "cam");
    expect((await service.completeFile({ sessionId: SESSION, fileId: heic.fileId })).ok).toBe(true);
    const [heicPart] = parts(heic.fileId);
    expect([heicPart[0], heicPart[1], heicPart[2]]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("S7: a renamed .docx is refused on its first chunk, before any renderer runs", async () => {
    const { service, upload, keys } = intake();
    await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
    const docx = await upload(fixture("renamed-document.docx"), "bill.pdf");
    expect(docx.refused).toBe("UNSUPPORTED_FORMAT");
    expect(keys(docx.fileId)).toEqual([]);
  });

  it("locks the encrypted PDF and keeps only its original", async () => {
    const { service, upload, keys } = intake();
    await service.setBillStage({ sessionId: SESSION, billStage: "at-discharge" });
    const locked = await upload(fixture("active-content-2-pages-encrypted.pdf"), "x.pdf");
    const answer = await service.completeFile({ sessionId: SESSION, fileId: locked.fileId });
    expect(!answer.ok && answer.error.code).toBe("PASSWORD_REQUIRED");
    expect(keys(locked.fileId).map((k) => k.split("/").pop())).toEqual(["o"]);
  });
});
