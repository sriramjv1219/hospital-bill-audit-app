// C2 /rules/changes/{changeId}/approve: built with the internal boundary wrapper (rules-access Bolt 13; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/rules/changes/{changeId}/approve"];

export const POST = route.POST;
