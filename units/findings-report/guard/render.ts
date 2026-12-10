import "@/units/findings-report/boundary";
import {
  BILL_TEXT_SLOTS,
  type Template,
  type TemplateSlot,
} from "@/units/findings-report/model/catalogue";

/*
 * Fills a typed template (TS-1). It gives two strings: the text shown, and the text the guard
 * checks, in which every slot holding text read from the bill is a neutral token (BR12.1, BR12.5).
 */

/** The values of the slots and facts a template may name. */
export interface SlotValues {
  readonly slots: Partial<Record<TemplateSlot, string>>;
  readonly facts?: Readonly<Record<string, string>>;
}

/** A filled template. */
export interface Rendered {
  /** The text shown to the family. */
  readonly text: string;
  /** The same text with bill-quoted slots as neutral tokens, for the guard. */
  readonly checkText: string;
  /** The slots and facts the template named but that had no value. */
  readonly missing: readonly string[];
}

/** The neutral token a bill-quoted slot becomes in the guard's text. */
export function neutralToken(slot: TemplateSlot): string {
  return `[${slot}]`;
}

/** Fills a template from its slot values. */
export function render(template: Template, values: SlotValues): Rendered {
  let text = "";
  let checkText = "";
  const missing: string[] = [];
  for (const piece of template) {
    if (typeof piece === "string") {
      text += piece;
      checkText += piece;
    } else if ("slot" in piece) {
      const value = values.slots[piece.slot];
      if (value === undefined) {
        missing.push(piece.slot);
        continue;
      }
      text += value;
      checkText += BILL_TEXT_SLOTS.includes(piece.slot) ? neutralToken(piece.slot) : value;
    } else {
      const value = values.facts?.[piece.fact];
      if (value === undefined) {
        missing.push(piece.fact);
        continue;
      }
      text += value;
      checkText += value;
    }
  }
  return { text, checkText, missing };
}

/** Cuts a text quoted from the bill to a length, at a character boundary. */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
