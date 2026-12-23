// C2 /rules/changes/{changeId}: built with the internal boundary wrapper (internal-ui CN-IU4; rules-access security-design.md 2).
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";

const route = INTERNAL_ROUTES["/rules/changes/{changeId}"];

export const GET = route.GET;
