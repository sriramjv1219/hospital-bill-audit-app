// The findings-report unit runs on the server only (security-design section 1). Every server-side
// entry point of the unit imports this module, so a client component that reaches the unit fails
// the build. `checkWording/` and `wording/wordingRules.ts` never import it: they are browser-safe.
import "server-only";

export {};
