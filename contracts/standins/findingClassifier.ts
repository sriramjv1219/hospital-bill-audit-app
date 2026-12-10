import "server-only";
import type { FindingClassifier } from "@/contracts/types/interfaces/units";
import { createFindingClassifier } from "@/units/findings-report";

/**
 * The composition point of the finding classifier (change note CN-22, CN-IF2; infrastructure
 * review R-17). The accuracy runner imports the classifier from here, never from findings-report,
 * so its dependency stays on contracts; the container binds the same one.
 */
export function bindFindingClassifier(): FindingClassifier {
  return createFindingClassifier();
}
