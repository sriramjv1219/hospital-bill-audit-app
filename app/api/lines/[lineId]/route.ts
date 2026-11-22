// C1 /lines/{lineId}: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/lines/{lineId}"];

export const PATCH = route.PATCH.handler;
