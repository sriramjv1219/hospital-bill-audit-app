// Plan Step 8: the store's clock bounds and the owner-only offset (R-06, R-13; Infra R-01, R-03).
// This file moves the offset in its own database only; database files run one at a time.
import { createRecordTestDatabase, describeDb, type RecordTestDatabase } from "./recordDbHarness";

jest.setTimeout(300_000);

describeDb("record-store clock", () => {
  let db: RecordTestDatabase;
  beforeAll(async () => {
    db = await createRecordTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("starts at offset 0 and moves only as the owner", async () => {
    const admin = db.admin();
    expect(
      (await admin.query("SELECT offset_seconds FROM record_store.record_clock")).rows,
    ).toEqual([{ offset_seconds: 0 }]);
    const deletion = await db.as("hbc_rec_deletion");
    await expect(
      deletion.query("UPDATE record_store.record_clock SET offset_seconds = 60"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("follows a moved offset: a now that was in bounds is refused, the moved one is accepted", async () => {
    const admin = db.admin();
    const deletion = await db.as("hbc_rec_deletion");
    await admin.query("UPDATE record_store.record_clock SET offset_seconds = 3600");
    try {
      await expect(
        deletion.query("SELECT record_store.count_due_records(now(), interval '0')"),
      ).rejects.toMatchObject({ code: "HBR01" });
      const moved = await deletion.query(
        "SELECT record_store.count_due_records(now() + interval '1 hour', interval '0') AS n",
      );
      expect(moved.rows).toEqual([{ n: "0" }]);
      expect((await deletion.query("SELECT record_store.record_clock_offset() AS o")).rows).toEqual(
        [{ o: 3600 }],
      );
    } finally {
      await admin.query("UPDATE record_store.record_clock SET offset_seconds = 0");
    }
  });

  it("refuses an offset beyond its bounds", async () => {
    await expect(
      db.admin().query("UPDATE record_store.record_clock SET offset_seconds = 40000001"),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
