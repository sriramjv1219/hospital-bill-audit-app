// C1 /uploads/{fileId}/keep: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/uploads/{fileId}/keep"];

export const POST = route.POST.handler;
