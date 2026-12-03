// C2 /auth/sign-out: built with the internal boundary wrapper (rules-access Bolt 12; security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/auth/sign-out"];

export const POST = route.POST;
