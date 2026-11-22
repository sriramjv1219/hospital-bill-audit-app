#!/usr/bin/env node
// Fails on CodeQL findings with a security severity of 7.0 or above (high, critical);
// lists medium and lower findings without failing (team practice; Q1, Q1a).
// Usage: node scripts/check-codeql-sarif.mjs <sarif file or folder> [accepted-findings.json]
import { main } from "./lib/codeql-sarif.mjs";

process.exitCode = await main(process.argv.slice(2));
