import "@/units/findings-report/boundary";
import { GLOSSARY } from "@/units/findings-report/wording/glossary";
import { GUIDANCE } from "@/units/findings-report/wording/guidance";
import { HEDGE_WORDS } from "@/units/findings-report/wording/hedges";
import {
  BREAKDOWN_LABELS,
  CLASS_LABELS,
  CONFIDENCE_LABELS,
  DOCUMENT_NAMES,
  FAMILY_DOCUMENTS,
  LETTER_TITLES,
  NOT_RUN_LABELS,
  REFERENCE_NAMES,
  ROUTE_LABELS,
  TEXT,
  WHOM_LABELS,
} from "@/units/findings-report/wording/labels";
import {
  LADDER_TEXT,
  NO_DEADLINE_TEXT,
  deadlineText,
} from "@/units/findings-report/wording/ladder";
import { LETTER_TEMPLATES } from "@/units/findings-report/wording/letters/templates";
import { CHECK_PROFILES } from "@/units/findings-report/wording/profiles";
import { TIPS } from "@/units/findings-report/wording/tips";
import { REPORT_DISCLAIMERS, LETTER_DISCLAIMER } from "@/units/findings-report/wording/disclaimers";
import * as RULES from "@/units/findings-report/wording/wordingRules";

/*
 * The content version (TS-3; NFR17.3): stamped on every revision and letter. The digest is the
 * SHA-256 of the whole catalogue as `catalogueContent()` gives it; a test recomputes it and fails
 * when the wording changes while `CONTENT_VERSION` stays the same. Change both together, and the
 * founder approves the change (NFR17.2).
 */

/** The catalogue's content version. */
export const CONTENT_VERSION = "text-2026.12.2";

/** The SHA-256 of `catalogueContent()` for `CONTENT_VERSION`. */
export const CATALOGUE_DIGEST = "fce15171425c6439b11e87e946b22eed411546bee913b43ff672e395ae9c1add";

/** Function-valued texts are captured by their source, so a wording change inside one counts. */
function sourceOf(value: unknown): unknown {
  if (typeof value === "function") return value.toString();
  if (Array.isArray(value)) return value.map(sourceOf);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sourceOf(v)]));
  }
  return value;
}

/** Everything the catalogue holds, as plain data for the digest. */
export function catalogueContent(): unknown {
  return sourceOf({
    profiles: CHECK_PROFILES,
    letters: LETTER_TEMPLATES,
    guidance: GUIDANCE,
    glossary: GLOSSARY,
    tips: TIPS,
    ladder: { steps: LADDER_TEXT, noDeadline: NO_DEADLINE_TEXT, deadlineText },
    disclaimers: { report: REPORT_DISCLAIMERS, letter: LETTER_DISCLAIMER },
    hedges: HEDGE_WORDS,
    rules: { ...RULES },
    labels: {
      CLASS_LABELS,
      CONFIDENCE_LABELS,
      ROUTE_LABELS,
      WHOM_LABELS,
      BREAKDOWN_LABELS,
      NOT_RUN_LABELS,
      LETTER_TITLES,
      DOCUMENT_NAMES,
      REFERENCE_NAMES,
      FAMILY_DOCUMENTS,
      TEXT,
    },
  });
}
