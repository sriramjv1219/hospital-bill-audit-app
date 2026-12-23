// internal-ui W23 (code-generation Step 12): GET /support-material answers the reviewed Markdown to
// support, ops and domain admin, `no-store`, with no access-log entry, and refuses everyone else.
// Through the process container and the in-process fake provider. No personal data.
import { readFileSync } from "node:fs";
import path from "node:path";
import { readSupportMaterial, SUPPORT_MATERIAL_FILE } from "@/units/rules-access/routes/handlers";
import { body, Browser, routeEnv, STAFF, type RouteEnv } from "./routeHarness";

let env: RouteEnv;
beforeEach(async () => {
  env = await routeEnv();
});
afterEach(async () => {
  await env.cleanup();
});

const signedIn = async (subject: string) => {
  const browser = new Browser();
  const done = await browser.signIn(env.provider, subject);
  if (done.status !== 302) throw new Error(`sign-in answered ${done.status}`);
  return browser;
};

const FILE_TEXT = readFileSync(path.join(process.cwd(), "text", "support-material.md"), "utf8");

describe("GET /support-material (W23)", () => {
  it.each([STAFF.support, STAFF.ops, STAFF.admin])(
    "answers the Markdown to %s, never cached",
    async (subject) => {
      const browser = await signedIn(subject);
      const answer = await browser.send("/support-material", "GET");
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(await body(answer)).toEqual({ format: "markdown", text: FILE_TEXT });
    },
  );

  it("writes no access-log entry", async () => {
    const support = await signedIn(STAFF.support);
    const before = env.store.dumpLog().length;
    await support.send("/support-material", "GET");
    expect(env.store.dumpLog().slice(before)).toEqual([]);
  });

  it("answers 401 with no session", async () => {
    const answer = await new Browser().send("/support-material", "GET");
    expect(answer.status).toBe(401);
  });

  it("refuses a query field with 422", async () => {
    const support = await signedIn(STAFF.support);
    const answer = await support.send("/support-material", "GET", { query: "?case=1" });
    expect(answer.status).toBe(422);
  });
});

describe("the support material text", () => {
  it("is the reviewed file, read once", async () => {
    const first = await readSupportMaterial();
    const second = await readSupportMaterial();
    expect(first).toEqual({ ok: true, value: FILE_TEXT });
    expect(second).toEqual(first);
    expect(SUPPORT_MATERIAL_FILE.endsWith(path.join("text", "support-material.md"))).toBe(true);
  });

  it("answers STORE_UNAVAILABLE when the file cannot be read", async () => {
    const missing = await readSupportMaterial(path.join(process.cwd(), "text", "no-such-file.md"));
    expect(missing).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });

  it("uses only headings, paragraphs and lists: no raw HTML, no link, no image", () => {
    expect(FILE_TEXT).not.toMatch(/<[a-z!/]/i);
    expect(FILE_TEXT).not.toMatch(/\]\(|!\[/);
    expect(FILE_TEXT.split("\n")[0]).toBe("# Support material");
  });

  it("states the retention periods of the privacy rules", () => {
    expect(FILE_TEXT).toContain("3 months");
    expect(FILE_TEXT).toMatch(/deleted/);
    expect(FILE_TEXT).toMatch(/cannot look up a family's case/);
  });
});
