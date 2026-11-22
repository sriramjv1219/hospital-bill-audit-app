// C1 /plan: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/plan"];

export const PUT = route.PUT.handler;
