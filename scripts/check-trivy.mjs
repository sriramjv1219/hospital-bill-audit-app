#!/usr/bin/env node
// Fails on high and critical Trivy findings in the reader image unless accepted (Infrastructure
// Design R-09). Usage: node scripts/check-trivy.mjs <trivy-results.json> [accepted-findings.json]
import { main } from "./lib/trivy-results.mjs";

process.exitCode = await main(process.argv.slice(2));
