#!/usr/bin/env node
// Fails when an accepted security finding has no written reason, an expiry more than
// 90 days after acceptance, or has expired (team practice, Code Style).
// Usage: node scripts/check-accepted-findings.mjs [path/to/accepted-findings.json]
import { main } from "./lib/accepted-findings.mjs";

process.exitCode = await main(process.argv.slice(2));
