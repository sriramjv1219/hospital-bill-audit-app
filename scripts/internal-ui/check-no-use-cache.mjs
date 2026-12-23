#!/usr/bin/env node
// Fails when a "use cache" directive appears under app/internal, units/internal-ui or
// components/ui (internal-ui NFR8.1). Run by `npm run lint`.
// Usage: node scripts/internal-ui/check-no-use-cache.mjs [root]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../lib/no-use-cache.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

process.exitCode = await main(process.argv.slice(2), { root });
