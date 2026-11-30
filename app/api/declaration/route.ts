// C1 /declaration: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/declaration"];

export const POST = route.POST.handler;
