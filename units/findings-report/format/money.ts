import "@/units/findings-report/boundary";

// `formatRupees` and `groupIndian` moved to the browser-safe `contracts/shared/format/money.ts`
// (internal-ui NFR Design R-16) and are re-exported here, so every importer is unchanged.
export { formatRupees, groupIndian } from "@/contracts/shared/format/money";
