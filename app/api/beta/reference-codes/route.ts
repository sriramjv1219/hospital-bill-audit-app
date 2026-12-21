// C1 /beta/reference-codes: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/beta/reference-codes"];

export const GET = route.GET.handler;
