// C2 /rules/changes: built with the internal boundary wrapper (rules-access Bolt 13; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/rules/changes"];

export const GET = route.GET;
export const POST = route.POST;
