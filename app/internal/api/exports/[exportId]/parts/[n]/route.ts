// C2 /exports/{exportId}/parts/{n}: built with the internal boundary wrapper (test-set-quality Bolt 26; security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/exports/{exportId}/parts/{n}"];

export const GET = route.GET;
