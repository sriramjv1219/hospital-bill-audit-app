// C1 /session/keep-alive: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/session/keep-alive"];

export const POST = route.POST.handler;
