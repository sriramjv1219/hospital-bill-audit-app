// C1 /session/status: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/session/status"];

export const GET = route.GET.handler;
