/*
 * The cleaning step of a cut (document-intake security-design section 7; NFR7.9, NFR7.10): from
 * qpdf's JSON dump of the unlocked file, an update that removes from the catalog every way a PDF
 * can act or carry another file (opening actions, additional actions, the name tree with scripts
 * and attachments, the form and its XFA, the outline with its actions), and from every page its
 * additional actions and the annotations that link, play, attach or hold a form field. qpdf
 * applies the update and splits the cleaned file, and each part is checked again (check.ts).
 */

/** Catalog keys removed: actions, names (scripts and attachments), forms with XFA, outlines. */
export const CATALOG_KEYS_REMOVED = [
  "/OpenAction",
  "/AA",
  "/Names",
  "/AcroForm",
  "/Outlines",
] as const;

/** Annotation subtypes removed from every page. */
export const ANNOTATIONS_REMOVED = new Set([
  "/Link",
  "/Widget",
  "/Screen",
  "/Movie",
  "/Sound",
  "/RichMedia",
  "/FileAttachment",
  "/3D",
]);

/** The keys no part may hold after cleaning (check.ts). */
export const FORBIDDEN_KEYS = [
  "/JS",
  "/JavaScript",
  "/OpenAction",
  "/AA",
  "/Launch",
  "/URI",
  "/EmbeddedFile",
  "/EmbeddedFiles",
  "/RichMedia",
  "/XFA",
  "/AcroForm",
] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The dump's object table, from `qpdf --json-output=2`. */
export function objectsOf(dump: unknown): Json {
  const qpdf = isObject(dump) && Array.isArray(dump.qpdf) ? dump.qpdf : undefined;
  if (!qpdf || !isObject(qpdf[1])) throw new Error("not a qpdf JSON dump");
  return qpdf[1];
}

/** The update for `--update-from-json`, built from the dump of the unlocked file. */
export function cleaningUpdate(dump: unknown): Json {
  const qpdf = (dump as { qpdf: unknown[] }).qpdf;
  const objects = objectsOf(dump);
  const trailer = objects.trailer;
  const rootRef = isObject(trailer) && isObject(trailer.value) ? trailer.value["/Root"] : undefined;
  if (typeof rootRef !== "string") throw new Error("no catalog");
  const root = objects[`obj:${rootRef}`];
  if (!isObject(root) || !isObject(root.value)) throw new Error("no catalog");
  const update: Json = {};
  const catalog = { ...root.value };
  for (const key of CATALOG_KEYS_REMOVED) delete catalog[key];
  update[`obj:${rootRef}`] = { value: catalog };
  for (const [key, object] of Object.entries(objects)) {
    const value = isObject(object) ? object.value : undefined;
    if (!isObject(value) || value["/Type"] !== "/Page") continue;
    const page = { ...value };
    delete page["/AA"];
    if (Array.isArray(page["/Annots"])) {
      page["/Annots"] = page["/Annots"].filter((ref) => {
        if (typeof ref !== "string") return false; // inline annotations are dropped
        const annotation = objects[`obj:${ref}`];
        const subtype =
          isObject(annotation) && isObject(annotation.value)
            ? annotation.value["/Subtype"]
            : undefined;
        return typeof subtype === "string" && !ANNOTATIONS_REMOVED.has(subtype);
      });
    } else if (page["/Annots"] !== undefined) {
      delete page["/Annots"]; // an indirect annotation array is dropped whole
    }
    update[key] = { value: page };
  }
  return { qpdf: [qpdf[0], update] };
}

/** Every dictionary key anywhere in a JSON value. */
export function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysIn(v, found);
  else if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      keysIn(v, found);
    }
  } else if (typeof value === "string" && value.startsWith("/")) {
    // Names used as values, such as `/S /JavaScript` or `/S /Launch`.
    found.add(value);
  }
  return found;
}

/** The forbidden keys a part's dump still holds; empty when the part is clean. */
export function forbiddenIn(dump: unknown): string[] {
  const keys = keysIn(objectsOf(dump));
  return FORBIDDEN_KEYS.filter((k) => keys.has(k));
}
