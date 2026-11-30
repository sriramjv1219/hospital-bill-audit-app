// How `server-only` resolves outside Next.js, for Node scripts (the OpenAPI generator).
// Next.js resolves `server-only` to its compiled copy of the marker package, whose
// `react-server` export is an empty module and whose default export throws. This makes
// the same choice: the empty module only under `--conditions=react-server`, the throwing
// guard otherwise (NFR7.6).

const MARKER = "next/dist/compiled/server-only";

/** A `module.registerHooks` resolve hook that resolves `server-only` as Next.js does. */
export function resolveServerOnly(specifier, context, nextResolve) {
  if (specifier !== "server-only") return nextResolve(specifier, context);
  const isServer = (context.conditions ?? []).includes("react-server");
  return nextResolve(`${MARKER}/${isServer ? "empty.js" : "index.js"}`, context);
}
