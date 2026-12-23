// C2 /rules/labelling-settings: built with the internal boundary wrapper (rules-access Bolt 13; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/rules/labelling-settings"];

export const PUT = route.PUT;
export const GET = route.GET;
