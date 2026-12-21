// The qpdf route test (document-intake code-generation Step 15; security-design section 7; the
// founder's decision of 2026-12-21). The built renderer, run as the unit runs it — under
// `--permission --allow-fs-read=<program folder>` with an empty environment, through the
// child-process transport and the unit's own client — loads the pinned qpdf build through the
// `process.binding("constants")` shim and runs the whole route on qpdf's in-memory file system:
// unlock with `--password-file`, dump, clean, split and check, on a synthetic encrypted 2-page PDF.
// Standard error is captured here, which the transport itself never reads.
import { spawn } from "node:child_process";
import {
  encodeIntakeRequestPrefix,
  parseIntakeAnswerHeader,
} from "@/contracts/server/renderer/protocol";
import {
  defaultIntakeChildOptions,
  intakeChildArguments,
} from "@/units/document-intake/render/transports/childProcess";
import {
  activeContentPdf,
  encryptPdf,
  FORBIDDEN_KEYS,
  ROUTE_OWNER_PASSWORD,
  ROUTE_USER_PASSWORD,
} from "@/scripts/document-intake/make-fixtures";
import { bundleMissing, describeIf } from "../rendererHarness";
import { childTransport, cut } from "./intakeHarness";

jest.setTimeout(120_000);

/** Node's own warning for `--allow-addons`, the one line its permission model prints itself. */
const NODE_ADDON_WARNING =
  /^\(node:\d+\) SecurityWarning: The flag --allow-addons must be used with extreme caution\. It could invalidate the permission model\.\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n$/;

/** Runs the renderer once with the unit's flags, capturing standard output and error. */
function runRenderer(
  password: string,
  file: Uint8Array,
): Promise<{ stdout: Buffer; stderr: string; exit: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, intakeChildArguments(defaultIntakeChildOptions()), {
      env: {} as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("close", (exit) =>
      resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8"), exit }),
    );
    const prefix = encodeIntakeRequestPrefix(
      { requestId: `req_${"r".repeat(22)}`, mode: "intake-cut", maxPages: 60 },
      new TextEncoder().encode(password),
    );
    if (!prefix.ok) throw new Error(prefix.reason);
    child.stdin.on("error", () => undefined);
    child.stdin.end(Buffer.concat([prefix.value, file]));
  });
}

function headerOf(stdout: Buffer) {
  const at = stdout.indexOf(0x0a);
  const parsed = parseIntakeAnswerHeader(stdout.subarray(0, at), {
    requestId: `req_${"r".repeat(22)}`,
    mode: "intake-cut",
    maxPages: 60,
  });
  if (!parsed.ok) throw new Error(`answer refused: ${parsed.reason}`);
  return parsed.value;
}

describeIf(
  "the qpdf route inside the renderer's permission model (Step 15)",
  bundleMissing(),
  () => {
    let encrypted: Uint8Array;
    beforeAll(async () => {
      encrypted = await encryptPdf(activeContentPdf(), ROUTE_USER_PASSWORD, ROUTE_OWNER_PASSWORD);
    });

    it("runs under the unit's flags: --permission and read access to the program folders only", () => {
      const args = intakeChildArguments(defaultIntakeChildOptions());
      expect(args[0]).toBe("--permission");
      expect(
        args
          .filter((a) => a.startsWith("--allow-"))
          .every((a) => a.startsWith("--allow-fs-read=") || a === "--allow-addons"),
      ).toBe(true);
      expect(
        args.some((a) => a.startsWith("--allow-fs-write") || a.startsWith("--allow-child-process")),
      ).toBe(false);
    });

    it("unlocks with --password-file, cleans and splits a synthetic encrypted 2-page PDF", async () => {
      const { answer, parts } = await cut(childTransport(), encrypted, {
        password: ROUTE_USER_PASSWORD,
      });
      expect(answer.outcome).toMatchObject({
        kind: "ok",
        format: "pdf",
        pageCount: 2,
        encrypted: true,
      });
      expect(parts).toHaveLength(2);
      for (const part of parts) {
        const text = Buffer.from(part).toString("latin1");
        expect(text.startsWith("%PDF-")).toBe(true);
        for (const key of FORBIDDEN_KEYS)
          expect(text.includes(`${key} `) || text.includes(`${key}(`)).toBe(false);
      }
      if (answer.outcome.kind === "ok") expect(answer.outcome.text).toContain("FINAL BILL");
    });

    it("answers wrong-password for the wrong password, and encrypted when none is sent", async () => {
      const wrong = await cut(childTransport(), encrypted, { password: "not-the-password" });
      expect(wrong.answer.outcome).toEqual({ kind: "wrong-password" });
      const none = await cut(childTransport(), encrypted);
      expect(none.answer.outcome).toEqual({ kind: "encrypted" });
    });

    it("writes nothing of its own to standard error, never the password, and exits normally", async () => {
      for (const password of [ROUTE_USER_PASSWORD, "not-the-password"]) {
        const { stdout, stderr, exit } = await runRenderer(password, encrypted);
        expect(exit).toBe(0);
        expect(stderr === "" || NODE_ADDON_WARNING.test(stderr)).toBe(true);
        expect(stderr).not.toContain(password);
        expect(stdout.includes(Buffer.from(password))).toBe(false);
        expect(headerOf(stdout).outcome).toBe(
          password === ROUTE_USER_PASSWORD ? "ok" : "wrong-password",
        );
      }
    });

    it("removes the active content: the uncleaned file had it, the parts do not", async () => {
      const plain = activeContentPdf();
      const raw = Buffer.from(plain).toString("latin1");
      for (const key of [
        "/JS",
        "/JavaScript",
        "/OpenAction",
        "/AA",
        "/Launch",
        "/URI",
        "/EmbeddedFile",
      ])
        expect(raw).toContain(key);
      const { parts } = await cut(childTransport(), plain);
      expect(parts).toHaveLength(2);
      for (const part of parts) {
        const text = Buffer.from(part).toString("latin1");
        for (const key of ["/JavaScript", "/OpenAction", "/Launch", "/URI", "/EmbeddedFile", "/AA"])
          expect(text).not.toContain(key);
      }
    });
  },
);
