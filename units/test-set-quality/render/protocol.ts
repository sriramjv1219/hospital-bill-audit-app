/*
 * The renderer protocol moved to `contracts/server/renderer/protocol.ts` (document-intake
 * code-generation Step 3, change note CN-DI5), so document-intake uses it without depending on
 * this unit. This path re-exports it unchanged; it imports nothing else, as the sandboxed
 * renderer program bundles it.
 */
export * from "../../../contracts/server/renderer/protocol";
