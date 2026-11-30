// C1 /letters/{letterType}: every handler is built with the shared boundary wrapper (BR10.5).
import { FAMILY_API } from "@/contracts/standins/familyApi";

const route = FAMILY_API["/letters/{letterType}"];

export const GET = route.GET.handler;
