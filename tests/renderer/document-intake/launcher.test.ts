// The launcher form (document-intake code-generation Step 16; R-02, R-03): the intake renderer
// started by systemd for one connection on hbc-renderer-intake.socket. The renderer process is gone
// after a time-out and after its client closes the connection; the intake socket refuses a fifth
// connection while test-set-quality's eight are served; the shared slice caps both; and the cut
// itself works through the socket transport. Needs Linux with systemd and the units installed by
// `sudo renderer/launcher/install.sh`; elsewhere it skips with that reason (a failure in CI).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { textPdf } from "@/scripts/document-intake/make-fixtures";
import { IntakeSocketTransport } from "@/units/document-intake/render/transports/socket";
import { describeIf } from "../rendererHarness";
import { cut } from "./intakeHarness";

jest.setTimeout(300_000);

const INTAKE_SOCKET = "/run/hbc-renderer-intake.sock";
const TEST_SET_SOCKET = "/run/hbc-renderer.sock";

function launcherMissing(): string | undefined {
  if (process.platform !== "linux") return "the systemd launcher needs Linux with systemd";
  for (const unit of ["hbc-renderer-intake.socket", "hbc-renderer.socket"]) {
    const active = spawnSync("systemctl", ["is-active", unit], { encoding: "utf8" });
    if (active.status !== 0) return `${unit} is not installed (sudo renderer/launcher/install.sh)`;
  }
  return existsSync(INTAKE_SOCKET) ? undefined : "the intake launcher socket is missing";
}

/** Intake renderer services running now. */
function intakeRenderers(): number {
  const out = execFileSync(
    "systemctl",
    ["list-units", "--type=service", "--state=running", "--no-legend", "hbc-renderer-intake@*"],
    { encoding: "utf8" },
  );
  return out.split("\n").filter((l) => l.trim().length > 0).length;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function open(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

/** True when the connection is closed by the launcher before any answer. */
function closedUnanswered(socket: Socket, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let data = false;
    socket.on("data", () => (data = true));
    socket.once("close", () => resolve(!data));
    setTimeout(() => resolve(false), ms);
  });
}

describeIf("the intake launcher", launcherMissing(), () => {
  const transport = () => new IntakeSocketTransport(INTAKE_SOCKET);

  it("cuts a synthetic PDF through the launcher socket", async () => {
    const { answer, parts } = await cut(transport(), textPdf(3));
    expect(answer.outcome).toMatchObject({ kind: "ok", pageCount: 3 });
    expect(parts).toHaveLength(3);
  });

  it("leaves no renderer behind after a time-out", async () => {
    const before = intakeRenderers();
    const { answer } = await cut(transport(), textPdf(1), { workingLimitMs: 1 });
    expect(answer.outcome).toEqual({ kind: "timeout" });
    await pause(1_000);
    expect(intakeRenderers()).toBe(before);
  });

  it("ends the renderer when its client closes the connection (R-02)", async () => {
    const before = intakeRenderers();
    const socket = await open(INTAKE_SOCKET);
    socket.write(
      Buffer.from('{"requestId":"req_0000000000000000000001","mode":"intake-cut","maxPages":60}\n'),
    );
    await pause(500);
    expect(intakeRenderers()).toBe(before + 1);
    socket.destroy();
    await pause(1_000);
    expect(intakeRenderers()).toBe(before);
  });

  it("refuses the fifth intake connection while test-set-quality's eight are served", async () => {
    const testSet = await Promise.all(Array.from({ length: 8 }, () => open(TEST_SET_SOCKET)));
    const intake = await Promise.all(Array.from({ length: 4 }, () => open(INTAKE_SOCKET)));
    try {
      const fifth = await open(INTAKE_SOCKET);
      expect(await closedUnanswered(fifth, 5_000)).toBe(true);
      fifth.destroy();
    } finally {
      for (const s of [...testSet, ...intake]) s.destroy();
    }
  });

  it("puts both renderer services in one slice with the host-wide cap", () => {
    for (const unit of ["hbc-renderer-intake@.service", "hbc-renderer@.service"]) {
      const slice = execFileSync("systemctl", ["show", "-p", "Slice", "--value", unit], {
        encoding: "utf8",
      });
      expect(slice.trim()).toBe("hbc-renderer.slice");
    }
    const max = execFileSync(
      "systemctl",
      ["show", "-p", "MemoryMax", "--value", "hbc-renderer.slice"],
      {
        encoding: "utf8",
      },
    );
    expect(Number(max.trim())).toBe(8704 * 1024 * 1024);
    const runtime = execFileSync(
      "systemctl",
      ["show", "-p", "RuntimeMaxUSec", "--value", "hbc-renderer-intake@.service"],
      { encoding: "utf8" },
    );
    expect(runtime.trim()).toBe("35s");
  });
});
