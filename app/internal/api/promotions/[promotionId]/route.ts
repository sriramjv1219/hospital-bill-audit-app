// C2 /promotions/{promotionId}: built with the internal boundary wrapper (test-set-quality Bolt 26; security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/promotions/{promotionId}"];

export const GET = route.GET;
