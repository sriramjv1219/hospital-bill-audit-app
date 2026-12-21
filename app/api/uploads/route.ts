// C1 /uploads: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/uploads"];

export const GET = route.GET.handler;
export const POST = route.POST.handler;
