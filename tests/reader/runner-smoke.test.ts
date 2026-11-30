// Runner readiness for the reader test environment (plan Step 2).
import { dockerAvailable, describeWithDocker } from "./docker";
import { spawnSync } from "node:child_process";

describe("reader test environment runner", () => {
  it("reports whether Docker is present", () => {
    expect(typeof dockerAvailable()).toBe("boolean");
  });
});

describeWithDocker("Docker for the reader image", () => {
  it("offers the null network driver that network mode none needs", () => {
    const info = spawnSync("docker", ["info", "--format", "{{json .Plugins.Network}}"], {
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(info.status).toBe(0);
    expect(info.stdout).toContain("null");
  });
});
