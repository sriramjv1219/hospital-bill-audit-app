// HEIC in both forms (document-intake code-generation Step 16; Q4): the committed synthetic HEIC
// photo (made from a synthetic PNG by the fixture script on macOS) is decoded by the pinned libheif
// and saved as JPEG, with no HEIF box left; a damaged HEIC is refused. The LGPL notices ship in the
// program folder.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HEIC_FIXTURE } from "@/scripts/document-intake/make-fixtures";
import { cut, describeForms } from "./intakeHarness";

jest.setTimeout(300_000);

describeForms("HEIC photos", (form) => {
  const heic = new Uint8Array(readFileSync(HEIC_FIXTURE));

  it("decodes HEIC and answers one JPEG part", async () => {
    const { answer, parts } = await cut(form.transport(), heic);
    expect(answer.outcome).toMatchObject({
      kind: "ok",
      format: "heic",
      pageCount: 1,
      encrypted: false,
    });
    expect(parts).toHaveLength(1);
    expect([parts[0][0], parts[0][1]]).toEqual([0xff, 0xd8]);
    expect(Buffer.from(parts[0]).includes(Buffer.from("ftyp"))).toBe(false);
  });

  it("refuses a damaged HEIC", async () => {
    const { answer } = await cut(form.transport(), heic.slice(0, 64));
    expect(answer.outcome).toEqual({ kind: "damaged" });
  });
});

describe("libheif licence notices", () => {
  it("ship beside the build in the program folder", () => {
    const dir = path.join(process.cwd(), "node_modules", "libheif-js");
    expect(existsSync(path.join(dir, "LICENSE"))).toBe(true);
    expect(existsSync(path.join(dir, "libheif-wasm", "LICENSE"))).toBe(true);
    expect(readFileSync(path.join(dir, "libheif-wasm", "LICENSE"), "utf8")).toMatch(
      /LESSER GENERAL PUBLIC LICENSE/,
    );
  });
});
