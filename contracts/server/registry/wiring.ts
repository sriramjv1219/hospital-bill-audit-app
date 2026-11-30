import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { fail, okVoid } from "@/contracts/server/errors/result";
import {
  deletionList,
  entitiesOwnedBy,
  type DeletionOwner,
} from "@/contracts/server/registry/sessionKeyed";

/** The wired SessionDataOwner implementations, by owner unit. */
export type WiredOwners = Partial<Record<DeletionOwner, SessionDataOwner>>;

/**
 * The registry drift check (BR5.3, BR5.8): fails when a registry owner has no wired
 * implementation, or when an owner's `listSessionKeyedEntities` differs from its registry
 * entries. Used at start-up and by the registry test.
 */
export function checkWiring(owners: WiredOwners): Result<void> {
  for (const owner of deletionList()) {
    const impl = owners[owner];
    if (!impl) return fail("INTERNAL", `registry owner ${owner} is not wired`);
    const declared = [...impl.listSessionKeyedEntities()].sort();
    const registered = entitiesOwnedBy(owner).sort();
    const same =
      declared.length === registered.length && declared.every((e, i) => e === registered[i]);
    if (!same)
      return fail("INTERNAL", `owner ${owner} declares entities that differ from the registry`);
  }
  return okVoid();
}
