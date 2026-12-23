import "server-only";

/*
 * The ID kinds moved to the browser-safe `contracts/shared/library/ids.ts` (change note CN-IU6;
 * internal-ui NFR Design R-15) and are re-exported here, so every importer keeps importing them
 * from this file, unchanged.
 */
export {
  ID_KINDS,
  ID_KIND_NAMES,
  RANDOM_ID_LENGTH,
  RANDOM_PART_PATTERN,
  NAMED_PART_PATTERN,
  NAMED_PART_MAX,
  idPattern,
  type IdKindDefinition,
} from "@/contracts/shared/library/ids";
