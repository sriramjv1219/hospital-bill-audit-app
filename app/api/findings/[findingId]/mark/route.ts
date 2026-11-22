// C1 /findings/{findingId}/mark: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/findings/{findingId}/mark"];

export const PUT = route.PUT.handler;
