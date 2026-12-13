// C2 /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}: built with the internal boundary wrapper (test-set-quality Bolt 24; security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}"];

export const PUT = route.PUT;
