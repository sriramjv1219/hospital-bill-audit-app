import "@/units/findings-report/boundary";
import type { GlossaryTerm } from "@/units/findings-report/model/catalogue";

/*
 * Glossary terms, explained inline at their first use in each report part (BR12.8; AC5.5.1).
 * Founder-owned wording (NFR17.2).
 */

const v = "1";

export const GLOSSARY: readonly GlossaryTerm[] = [
  {
    termId: "mrp",
    term: "MRP",
    forms: ["MRP"],
    plainExplanation: "the highest price printed on the pack",
    version: v,
  },
  {
    termId: "ceiling-price",
    term: "ceiling price",
    forms: ["ceiling price", "ceiling prices"],
    plainExplanation: "the most a seller may charge for some drugs, set by the government",
    version: v,
  },
  {
    termId: "itemised-bill",
    term: "itemised bill",
    forms: ["itemised bill", "itemised bills"],
    plainExplanation: "a bill that lists each charge on its own line",
    version: v,
  },
  {
    termId: "package",
    term: "package",
    forms: ["package rate", "package price"],
    plainExplanation: "one fixed price that covers a set of care",
    version: v,
  },
  {
    termId: "consumables",
    term: "consumables",
    forms: ["consumables", "consumable"],
    plainExplanation: "items used up during care, such as gloves and syringes",
    version: v,
  },
  {
    termId: "interim-bill",
    term: "interim bill",
    forms: ["interim bill", "interim bills"],
    plainExplanation: "a bill given during the stay, before the final bill",
    version: v,
  },
  {
    termId: "advance",
    term: "advance",
    forms: ["advances", "advance paid"],
    plainExplanation: "money paid before the final bill",
    version: v,
  },
];
