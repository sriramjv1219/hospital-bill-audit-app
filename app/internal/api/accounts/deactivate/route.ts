// C2 /accounts/deactivate: built with the internal boundary wrapper (rules-access Bolt 12; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/accounts/deactivate"];

export const POST = route.POST;
