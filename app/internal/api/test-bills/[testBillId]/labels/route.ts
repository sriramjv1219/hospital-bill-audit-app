// C2 /test-bills/{testBillId}/labels: built with the internal boundary wrapper (test-set-quality Bolt 24; security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/test-bills/{testBillId}/labels"];

export const GET = route.GET;
export const POST = route.POST;
