// Architecture: every session-keyed entity of feedback-insights is created through the guarded
// store's `entity<T>`, and no unguarded write path exists (plan Step 22; change note CN-35;
// security-design section 3; contracts BR5.9). The checks read source files only.
import path from "node:path";
import { read, rel, sourceFiles, UNIT_DIR, withoutComments, ROOT } from "./sources";

const UNIT_FILES = sourceFiles(UNIT_DIR);
const SESSION_STORE = path.join(UNIT_DIR, "session/sessionFeedbackStore.ts");

/** The session-keyed entities this unit owns, read from the registry source. */
function ownedEntities(): string[] {
  const registry = withoutComments(
    read(path.join(ROOT, "contracts/server/registry/sessionKeyed.ts")),
  );
  return [...registry.matchAll(/\{\s*entity:\s*"(\w+)",\s*ownerUnit:\s*"feedback-insights"/g)].map(
    (m) => m[1],
  );
}

describe("session-keyed writes go through the guarded store (CN-35)", () => {
  it("the registry lists the unit's five session-keyed entities", () => {
    expect(ownedEntities().sort()).toEqual(
      [
        "FeedbackRateCount",
        "FindingRating",
        "InterestClickFlag",
        "PlanAnswer",
        "RecordWriteToken",
      ].sort(),
    );
  });

  it("each of them is created with entity<T> in sessionFeedbackStore.ts, once", () => {
    const code = withoutComments(read(SESSION_STORE));
    for (const name of ownedEntities()) {
      const hits = [...code.matchAll(new RegExp(`\\.entity\\(\\s*"${name}"`, "g"))];
      expect({ name, count: hits.length }).toEqual({ name, count: 1 });
    }
  });

  it("no other file of the unit creates an entity or builds a session store", () => {
    for (const file of UNIT_FILES) {
      if (file === SESSION_STORE) continue;
      const code = withoutComments(read(file));
      expect({ file: rel(file), hit: /\.entity\s*\(/.test(code) }).toEqual({
        file: rel(file),
        hit: false,
      });
      expect({ file: rel(file), hit: /new\s+\w*(Keyed|Guarded)\w*Store\s*\(/.test(code) }).toEqual({
        file: rel(file),
        hit: false,
      });
    }
  });

  it("no file of the unit holds a Map or object cache keyed by session", () => {
    for (const file of UNIT_FILES) {
      const code = withoutComments(read(file));
      const hit = /new\s+Map\s*<\s*SessionId\b/.test(code) || /Record\s*<\s*SessionId\b/.test(code);
      expect({ file: rel(file), hit }).toEqual({ file: rel(file), hit: false });
    }
  });

  it("the guarded entity offers only marker-checked writes", () => {
    const code = withoutComments(
      read(path.join(ROOT, "contracts/server/store/guardedSessionStore.ts")),
    );
    const body = /export interface GuardedEntity<T> \{([\s\S]*?)\n\}/.exec(code)?.[1] ?? "";
    const methods = [...body.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => m[1]).sort();
    expect(methods).toEqual(
      [
        "find",
        "incrementIfOpen",
        "insertIfAbsentIfOpen",
        "list",
        "putIfOpen",
        "removeIfOpen",
      ].sort(),
    );
  });

  it("the unit's session code calls no write that skips the marker", () => {
    for (const file of UNIT_FILES) {
      const code = withoutComments(read(file));
      const hit = /\.(put|set|insert|increment|remove|delete)\s*\(\s*sessionId/.test(code);
      expect({ file: rel(file), hit }).toEqual({ file: rel(file), hit: false });
    }
  });
});
