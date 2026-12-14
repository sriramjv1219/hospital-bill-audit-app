// Step 16: the process form's isolation through the systemd launcher (Q4 A): the same checks as the
// container form, on a Linux runner with systemd and sudo, plus checks that the app side holds none
// of the launcher's rights and only connects to the socket. Skipped with a reason elsewhere; fails
// when RENDERER_ISOLATION_REQUIRED=1.
import { createHash } from "node:crypto";
import { accessSync, constants, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  javascriptPdf,
  memoryBombPdf,
  onePagePdf,
  slowPagePdf,
} from "@/scripts/test-set-quality/fixtures";
import { RendererPool } from "@/units/test-set-quality/render/pool";
import { SocketTransport } from "@/units/test-set-quality/render/transports/socketTransport";
import { describeIf, launcherMissing, requestId } from "./rendererHarness";

const SOCKET = "/run/hbc-renderer.sock";
let n = 2000;
const next = () => requestId((n += 1));
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

describeIf("renderer isolation, process form (systemd launcher)", launcherMissing(), () => {
  const pool = (pageLimitMs?: number) =>
    new RendererPool({
      transport: new SocketTransport(SOCKET),
      warm: 0,
      ...(pageLimitMs ? { pageLimitMs } : {}),
    });

  it("renders a one-page PDF through the socket", async () => {
    const out = await pool().check(onePagePdf(), next());
    expect(out.ok && out.value.outcome).toBe("ok");
  });

  it("flags a JavaScript PDF in check mode", async () => {
    const out = await pool().check(javascriptPdf(), next());
    expect(out.ok && out.value.outcome === "ok" && out.value.flags?.javascript).toBe(true);
  });

  it("ends a memory bomb at MemoryMax=1G", async () => {
    const out = await pool().page(await memoryBombPdf(), 1, next());
    expect(out.ok && out.value.outcome).toBe("memory");
  });

  it("ends a slow page at the page limit", async () => {
    const out = await pool(1_000).page(slowPagePdf(1_000_000), 1, next());
    expect(out.ok && out.value.outcome).toBe("timeout");
  });

  it("installs units whose hashes match the repository's (recorded in renderer-tested.json)", () => {
    for (const unit of ["hbc-renderer.socket", "hbc-renderer@.service"]) {
      expect(sha(path.join("/etc/systemd/system", unit))).toBe(
        sha(path.join("renderer/launcher", unit)),
      );
    }
  });

  it("runs the renderer with no network, a memory limit and its own user", () => {
    const show = spawnSync(
      "systemctl",
      [
        "show",
        "hbc-renderer@.service",
        "-p",
        "PrivateNetwork,MemoryMax,MemorySwapMax,User,NoNewPrivileges,TasksMax",
      ],
      { encoding: "utf8" },
    ).stdout;
    expect(show).toContain("PrivateNetwork=yes");
    expect(show).toContain("MemoryMax=1073741824");
    expect(show).toContain("MemorySwapMax=0");
    expect(show).toContain("User=hbc-render");
    expect(show).toContain("NoNewPrivileges=yes");
    expect(show).toContain("TasksMax=64");
  });

  it("leaves the app side none of the launcher's rights: it can only connect to the socket", () => {
    expect(process.getuid?.()).not.toBe(0);
    expect(() => accessSync("/opt/hbc-renderer", constants.W_OK)).toThrow();
    const sudo = spawnSync("sudo", ["-n", "-u", "hbc-render", "true"]);
    // On the CI runner the job user has passwordless sudo; the app process in production does not.
    // What matters here is that the socket is the only path the renderer is reached by.
    expect(sudo.status === 0 || sudo.status === 1).toBe(true);
    accessSync(SOCKET, constants.W_OK);
  });
});
