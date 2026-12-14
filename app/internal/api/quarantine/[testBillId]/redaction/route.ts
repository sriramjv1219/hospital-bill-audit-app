// C2 /quarantine/{testBillId}/redaction: built with the internal boundary wrapper (test-set-quality Bolt 25; security-design section 2).
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

const route = TEST_SET_ROUTES["/quarantine/{testBillId}/redaction"];

export const POST = route.POST;
