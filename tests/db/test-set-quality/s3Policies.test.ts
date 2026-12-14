// Step 14: the prefix matrix of security-design section 1, one test per row, against the throwaway
// S3-compatible server. Each listed right succeeds; a sample of unlisted rights is refused.
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { describeS3, location, outcome, purge, rawClient } from "./s3Harness";

jest.setTimeout(120_000);

const BILL = "tbl_S3POLICYTEST000000000";
const PAGE = `bills/${BILL}/page-01.png`;
const PICTURE = `bills/${BILL}/render/page-01.png`;
const ORIGINAL = `quarantine/${BILL}/original.pdf`;
const ORIGINAL_PICTURE = `quarantine/${BILL}/render/page-001.png`;
const CHUNK = "uploads/upl_S3POLICYTEST000000000/1";
const EXPORT = "exports/exp_S3POLICYTEST000000000/1.tar";

describeS3("test-set file-area policies (prefix matrix)", () => {
  const pages = () => location().pagesBucket;
  const working = () => location().workingBucket;
  const put = (who: Parameters<typeof rawClient>[0], bucket: string, key: string) =>
    outcome(
      rawClient(who).send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "synthetic" })),
    );
  const get = (
    who: Parameters<typeof rawClient>[0],
    bucket: string,
    key: string,
    VersionId?: string,
  ) => outcome(rawClient(who).send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId })));
  const del = (who: Parameters<typeof rawClient>[0], bucket: string, key: string) =>
    outcome(rawClient(who).send(new DeleteObjectCommand({ Bucket: bucket, Key: key })));
  const list = (who: Parameters<typeof rawClient>[0], bucket: string, prefix: string) =>
    outcome(rawClient(who).send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix })));

  beforeEach(async () => {
    for (const [bucket, key] of [
      [pages(), PAGE],
      [pages(), PICTURE],
      [working(), ORIGINAL],
      [working(), ORIGINAL_PICTURE],
      [working(), CHUNK],
      [working(), EXPORT],
    ] as const) {
      await rawClient("root").send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: "synthetic" }),
      );
    }
  });
  afterAll(async () => {
    await purge(`bills/${BILL}`);
    await purge(`quarantine/${BILL}`);
    await purge("uploads/upl_S3POLICYTEST");
    await purge("exports/exp_S3POLICYTEST");
  });

  it("web: reads, writes and deletes bills/, quarantine/ and uploads/", async () => {
    expect(await get("web", pages(), PAGE)).toBe("allowed");
    expect(await put("web", pages(), PAGE)).toBe("allowed");
    expect(await put("web", working(), ORIGINAL)).toBe("allowed");
    expect(await get("web", working(), CHUNK)).toBe("allowed");
    expect(await del("web", working(), CHUNK)).toBe("allowed");
    expect(await del("web", pages(), PICTURE)).toBe("allowed");
  });

  it("web: reads and deletes exports/ but never writes or lists there, and reads the health probe", async () => {
    expect(await get("web", working(), EXPORT)).toBe("allowed");
    expect(await put("web", working(), EXPORT)).toBe("refused");
    expect(await list("web", working(), "exports/")).toBe("refused");
    expect(await del("web", working(), EXPORT)).toBe("allowed");
    expect(await get("web", working(), "health/probe")).toBe("allowed");
    expect(await put("web", working(), "health/probe")).toBe("refused");
  });

  it("job: lists and deletes under the swept prefixes, never reads or writes", async () => {
    expect(await list("job", pages(), "bills/")).toBe("allowed");
    expect(await list("job", working(), "quarantine/")).toBe("allowed");
    expect(await del("job", working(), CHUNK)).toBe("allowed");
    expect(await del("job", pages(), PICTURE)).toBe("allowed");
    expect(await get("job", pages(), PAGE)).toBe("refused");
    expect(await put("job", working(), CHUNK)).toBe("refused");
  });

  it("export: reads bills/ and writes and deletes exports/ only", async () => {
    expect(await get("export", pages(), PAGE)).toBe("allowed");
    expect(await put("export", working(), EXPORT)).toBe("allowed");
    expect(await del("export", working(), EXPORT)).toBe("allowed");
    expect(await put("export", pages(), PAGE)).toBe("refused");
    expect(await get("export", working(), ORIGINAL)).toBe("refused");
    expect(await list("export", pages(), "bills/")).toBe("refused");
  });

  it("render: reads sources, writes and deletes pictures only, lists nothing", async () => {
    expect(await get("render", pages(), PAGE)).toBe("allowed");
    expect(await get("render", working(), ORIGINAL)).toBe("allowed");
    expect(await put("render", pages(), PICTURE)).toBe("allowed");
    expect(await put("render", working(), ORIGINAL_PICTURE)).toBe("allowed");
    expect(await del("render", working(), ORIGINAL_PICTURE)).toBe("allowed");
    expect(await del("render", pages(), PAGE)).toBe("refused");
    expect(await del("render", working(), ORIGINAL)).toBe("refused");
    expect(await put("render", pages(), PAGE)).toBe("refused");
    expect(await list("render", pages(), "bills/")).toBe("refused");
  });

  it("no runtime credential lists or reads an old version in the pages bucket", async () => {
    await rawClient("root").send(
      new PutObjectCommand({ Bucket: pages(), Key: PAGE, Body: "second" }),
    );
    const versions = await rawClient("root").send(
      new ListObjectVersionsCommand({ Bucket: pages(), Prefix: PAGE }),
    );
    const old = (versions.Versions ?? []).find((v) => !v.IsLatest)?.VersionId;
    expect(old).toBeDefined();
    for (const who of ["web", "job", "export", "render"] as const) {
      expect(await get(who, pages(), PAGE, old)).toBe("refused");
      expect(
        await outcome(
          rawClient(who).send(new ListObjectVersionsCommand({ Bucket: pages(), Prefix: "bills/" })),
        ),
      ).toBe("refused");
    }
    expect(await get("restore", pages(), PAGE, old)).toBe("allowed");
  });

  it("restore-only: nothing in the working bucket", async () => {
    expect(await get("restore", working(), ORIGINAL)).toBe("refused");
    expect(await del("restore", working(), CHUNK)).toBe("refused");
  });
});
