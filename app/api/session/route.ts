// C1 /session: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/session"];

export const POST = route.POST.handler;
export const DELETE = route.DELETE.handler;
