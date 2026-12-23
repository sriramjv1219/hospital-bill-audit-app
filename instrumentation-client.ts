/*
 * Runs in the browser before hydration (Next.js `instrumentation-client`). It turns zod's
 * just-in-time parser off in the browser: zod 4 probes `new Function` when it makes an object
 * schema, and under the strict internal policy (no 'unsafe-eval') that probe is reported as a
 * `securitypolicyviolation` even though zod catches it (internal-ui NFR7.3; code-generation Group 2,
 * where the rule-library forms first parse with the CN-IU6 schemas in the browser). zod reads its
 * global settings from `globalThis.__zod_globalConfig`, so this sets `jitless` without importing
 * zod and adds nothing to any page's bundle. The server is not affected.
 */
const target = globalThis as { __zod_globalConfig?: Record<string, unknown> };
target.__zod_globalConfig = Object.assign(target.__zod_globalConfig ?? {}, { jitless: true });

export {};
