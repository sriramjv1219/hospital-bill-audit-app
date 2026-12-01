#!/usr/bin/env node
// Prints the bill-analysis check-logic digest (Infrastructure Design section 1.1).
// Usage: node scripts/check-logic-digest.mjs [--list]
import { main } from "./lib/logic-digest.mjs";

process.exitCode = await main(process.argv.slice(2));
