#!/usr/bin/env node
// Points git at the committed `.githooks` folder so the pre-commit secret scan runs
// on the builder's machine (team practice: secrets scanned before each commit).
// Runs from `npm install` / `npm ci` through the `prepare` script.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

if (process.env.CI) {
  // The automatic checks run Gitleaks themselves; no local hook is needed there.
  process.exit(0);
}

if (!existsSync(".git")) {
  console.warn(
    "install-git-hooks: no .git folder here, so the pre-commit secret scan was not set up.",
  );
  process.exit(0);
}

try {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "inherit" });
  console.log("install-git-hooks: pre-commit secret scan enabled (core.hooksPath = .githooks).");
} catch (error) {
  console.error("install-git-hooks: could not set core.hooksPath:", error.message);
  process.exit(1);
}
