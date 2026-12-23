// C2 /test-bills/{testBillId}/labelling: built with the internal boundary wrapper (internal-ui change note CN-IU2; test-set-quality security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/test-bills/{testBillId}/labelling"];

export const GET = route.GET;
