// C2 /rules/catalogue-entries: built with the internal boundary wrapper (rules-access Bolt 13; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/rules/catalogue-entries"];

export const POST = route.POST;
export const GET = route.GET;
