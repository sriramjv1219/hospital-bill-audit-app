// Registered with `--import` by the OpenAPI scripts: applies resolveServerOnly to both
// `import` and `require` (node:module registerHooks), so server-only modules load under
// `--conditions=react-server` exactly as in a Next.js server build.
import { registerHooks } from "node:module";
import { resolveServerOnly } from "./server-only-resolve.mjs";

registerHooks({ resolve: resolveServerOnly });
