#!/usr/bin/env node
// Fails when a runtime dependency in package.json is not pinned to one exact version (TS-6, NFR7.9).
// Usage: node scripts/check-exact-versions.mjs [path/to/package.json]
import { main } from "./lib/exact-versions.mjs";

process.exitCode = await main(process.argv.slice(2));
