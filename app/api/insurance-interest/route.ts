// C1 /insurance-interest: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/insurance-interest"];

export const POST = route.POST.handler;
