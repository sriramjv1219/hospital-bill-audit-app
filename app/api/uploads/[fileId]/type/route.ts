// C1 /uploads/{fileId}/type: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/uploads/{fileId}/type"];

export const PUT = route.PUT.handler;
