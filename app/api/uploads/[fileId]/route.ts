// C1 /uploads/{fileId}: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/uploads/{fileId}"];

export const HEAD = route.HEAD.handler;
export const PATCH = route.PATCH.handler;
export const DELETE = route.DELETE.handler;
