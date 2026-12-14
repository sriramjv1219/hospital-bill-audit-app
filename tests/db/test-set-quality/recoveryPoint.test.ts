// Step 14: the recovery point (reliability-design section 8; Q3 A). A deleted working-bucket object
// leaves no version; a deleted page leaves an old version only the restore-only credential reads.
// Also the unit's S3 object store's ranged read and streamed write against the server.
import { GetObjectCommand, ListObjectVersionsCommand } from "@aws-sdk/client-s3";
import { describeS3, location, outcome, purge, rawClient, storeAs } from "./s3Harness";
import { collect } from "@/units/test-set-quality/files/objectStore";
import type { Result } from "@/contracts/types/errors";

function valueOf<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected success, got ${r.error.code}`);
  return r.value;
}

function errorOf<T>(r: Result<T>): string | undefined {
  return r.ok ? undefined : r.error.code;
}

jest.setTimeout(120_000);

const BILL = "tbl_S3RECOVERYTEST00000000";
const PAGE = `bills/${BILL}/page-01.png`;
const CHUNK = "uploads/upl_S3RECOVERYTEST00000000/1";
const bytes = (text: string) => new TextEncoder().encode(text);

describeS3("test-set recovery point", () => {
  afterAll(async () => {
    await purge(`bills/${BILL}`);
    await purge("uploads/upl_S3RECOVERYTEST");
  });

  it("leaves no version of a deleted working-bucket object", async () => {
    const web = storeAs("web");
    expect((await web.put(CHUNK, bytes("synthetic chunk"))).ok).toBe(true);
    expect((await web.delete(CHUNK)).ok).toBe(true);
    const versions = await rawClient("root").send(
      new ListObjectVersionsCommand({ Bucket: location().workingBucket, Prefix: CHUNK }),
    );
    expect(versions.Versions ?? []).toEqual([]);
    expect(valueOf(await web.exists(CHUNK))).toBe(false);
  });

  it("keeps a deleted page as an old version only the restore-only credential can read", async () => {
    const web = storeAs("web");
    expect((await web.put(PAGE, bytes("synthetic page"))).ok).toBe(true);
    expect((await web.delete(PAGE)).ok).toBe(true);
    expect(valueOf(await web.exists(PAGE))).toBe(false);
    const versions = await rawClient("restore").send(
      new ListObjectVersionsCommand({ Bucket: location().pagesBucket, Prefix: PAGE }),
    );
    const old = versions.Versions?.[0]?.VersionId;
    expect(old).toBeDefined();
    const read = await rawClient("restore").send(
      new GetObjectCommand({ Bucket: location().pagesBucket, Key: PAGE, VersionId: old }),
    );
    expect(await read.Body?.transformToString()).toBe("synthetic page");
    expect(
      await outcome(
        rawClient("web").send(
          new GetObjectCommand({ Bucket: location().pagesBucket, Key: PAGE, VersionId: old }),
        ),
      ),
    ).toBe("refused");
  });

  it("streams a write with its fingerprint and reads a byte range back", async () => {
    const web = storeAs("web");
    async function* parts() {
      yield bytes("synthetic ");
      yield bytes("streamed page");
    }
    const put = await web.put(PAGE, { stream: parts(), sizeBytes: 23 });
    expect(put.ok).toBe(true);
    if (put.ok) expect(put.value.sizeBytes).toBe(23);
    const range = await web.get(PAGE, { start: 10, end: 17 });
    if (!range.ok) throw new Error(range.error.reason);
    expect(new TextDecoder().decode(await collect(range.value, 100))).toBe("streamed");
    expect(errorOf(await web.get(`bills/${BILL}/page-09.png`))).toBe("NOT_FOUND");
  });

  it("lists by prefix with the job credential, and the web credential cannot list", async () => {
    const job = storeAs("job");
    const listed = await job.list(`bills/${BILL}/`);
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.value).toContain(PAGE);
    expect((await storeAs("web").list(`bills/${BILL}/`)).ok).toBe(false);
  });
});
