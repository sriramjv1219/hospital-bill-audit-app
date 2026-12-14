// Runner readiness for test-set-quality's database tests (code-generation Step 2): skips with a
// reason locally without the throwaway PostgreSQL, and fails in CI (describeDb).
import { Pool } from "pg";
import { adminUrl, describeDb } from "../rules-access/dbHarness";

describeDb("test-set-quality database runner readiness", () => {
  it("reaches the throwaway PostgreSQL", async () => {
    const pool = new Pool({ connectionString: adminUrl(), max: 1 });
    try {
      const { rows } = await pool.query<{ one: number }>("SELECT 1 AS one");
      expect(rows[0]?.one).toBe(1);
    } finally {
      await pool.end();
    }
  });
});
