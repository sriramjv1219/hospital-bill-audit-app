// C1 /beta/reference-codes/shown: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/beta/reference-codes/shown"];

export const POST = route.POST.handler;
