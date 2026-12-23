// C2 /test-bills/{testBillId}/label-draft: built with the internal boundary wrapper (internal-ui change note CN-IU3; security-design section 9).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/test-bills/{testBillId}/label-draft"];

export const GET = route.GET;
export const PUT = route.PUT;
export const DELETE = route.DELETE;
