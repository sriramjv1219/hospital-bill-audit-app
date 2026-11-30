// C1 /first-look: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/first-look"];

export const GET = route.GET.handler;
