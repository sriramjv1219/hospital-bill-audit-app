// C1 /case/bill-stage: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/case/bill-stage"];

export const PUT = route.PUT.handler;
