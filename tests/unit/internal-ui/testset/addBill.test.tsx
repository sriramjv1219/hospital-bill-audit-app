/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 32 (W11 steps 1 and 2; frontend-components section 5): each form
// check of "Add a bill", the bodies it sends, the real-bill refusal text, and the synthetic set file.
// Every ID, code and fingerprint is made up.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SYNTHETIC_NOTICE } from "@/contracts/shared/testSet/testSet";
import { CallPacer } from "@/units/internal-ui/api/callPacer";
import {
  checkAdd,
  checkCoverage,
  EMPTY_COVERAGE,
  emptyAddForm,
  MAX_SET_FILE_BYTES,
  readSyntheticSet,
  type AddForm,
  type CoverageForm,
} from "@/units/internal-ui/testset/addBill";
import { AddTestBillPage, SyntheticSetImport } from "@/units/internal-ui/testset/AddTestBillPage";
import { RESIDENCY_PAGE } from "@/units/internal-ui/uploads/ChunkedUploader";
import { errorText, t, tf } from "@/text/catalogue";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const GOOD: CoverageForm = {
  documentFormat: "photo",
  captureQuality: "good",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: "no",
};
const BILL_A = "tbl_HHHHHHHHHHHHHHHHHHHHHH";
const BILL_B = "tbl_IIIIIIIIIIIIIIIIIIIIII";
const HEX = "c".repeat(64);
const form = (over: Partial<AddForm>): AddForm => ({
  ...emptyAddForm(OPS_ID),
  coverage: GOOD,
  ...over,
});

describe("coverage checks", () => {
  it("needs every label and choice", () => {
    const { problems, coverage } = checkCoverage(EMPTY_COVERAGE);
    expect(coverage).toBeUndefined();
    expect(Object.keys(problems).sort()).toEqual(
      [
        "billType",
        "captureQuality",
        "documentFormat",
        "hasDischargeSummary",
        "hospitalType",
        "indianState",
        "procedureType",
      ].sort(),
    );
  });

  it("checks the capture quality fits the format", () => {
    expect(checkCoverage({ ...GOOD, documentFormat: "pdf" }).problems.captureQuality).toBe(
      "internal.add.quality-fit",
    );
    expect(
      checkCoverage({ ...GOOD, documentFormat: "pdf", captureQuality: "digital" }).coverage,
    ).toMatchObject({
      documentFormat: "pdf",
    });
    expect(checkCoverage({ ...GOOD, captureQuality: "digital" }).problems.captureQuality).toBe(
      "internal.add.quality-fit",
    );
  });

  it("refuses a label that is not lower-case words joined by hyphens", () => {
    expect(checkCoverage({ ...GOOD, indianState: "Tamil Nadu" }).problems.indianState).toBe(
      "internal.add.label-format",
    );
    expect(checkCoverage({ ...GOOD, indianState: "tamil-nadu" }).coverage).toMatchObject({
      indianState: "tamil-nadu",
      hasDischargeSummary: false,
    });
  });
});

describe("Add a bill checks", () => {
  it("needs a source", () => {
    expect(checkAdd(form({})).problems.source).toBe("internal.add.need-source");
  });

  it("builds a new consent with its kind, date, code and collector", () => {
    const { body, problems } = checkAdd(
      form({ source: "consented", givenOn: "2026-11-30", referenceCode: " AB12CD34 " }),
    );
    expect(problems).toEqual({});
    expect(body).toEqual({
      source: "consented",
      consent: {
        new: {
          consentKind: "personal-network-written",
          givenOn: "2026-11-30",
          referenceCode: "AB12CD34",
          collectedBy: OPS_ID,
        },
      },
      coverage: { ...GOOD, hasDischargeSummary: false },
    });
  });

  it("checks the consent date, code and collector", () => {
    const { problems } = checkAdd(
      form({
        source: "consented",
        givenOn: "30/11/2026",
        referenceCode: "AB-1",
        collectedBy: "me",
      }),
    );
    expect(problems).toMatchObject({
      givenOn: "internal.add.date",
      referenceCode: "internal.add.reference-code",
      collectedBy: "internal.add.staff-id",
    });
  });

  it("takes an existing consent by its ID", () => {
    expect(
      checkAdd(form({ source: "consented", consent: "existing", existing: "ccn_x" })).problems
        .existing,
    ).toBe("internal.add.consent-id");
    expect(
      checkAdd(
        form({ source: "consented", consent: "existing", existing: "ccn_JJJJJJJJJJJJJJJJJJJJJJ" }),
      ).body,
    ).toMatchObject({ consent: { existing: "ccn_JJJJJJJJJJJJJJJJJJJJJJ" } });
  });

  it("builds a synthetic bill with its answer-key fingerprint, and checks each field", () => {
    expect(
      checkAdd(
        form({
          source: "synthetic",
          testBillId: BILL_A,
          fingerprint: HEX,
          generatorVersion: "gen-1",
        }),
      ).body,
    ).toEqual({
      source: "synthetic",
      testBillId: BILL_A,
      coverage: { ...GOOD, hasDischargeSummary: false },
      answerKey: { fingerprint: HEX, generatorVersion: "gen-1" },
    });
    expect(
      checkAdd(
        form({
          source: "synthetic",
          testBillId: "tbl_1",
          fingerprint: "XYZ",
          generatorVersion: "a b",
        }),
      ).problems,
    ).toMatchObject({
      testBillId: "internal.add.bill-id",
      fingerprint: "internal.add.fingerprint",
      generatorVersion: "internal.add.version",
    });
  });
});

describe("synthetic set file", () => {
  const entry = (id: string) => ({
    testBillId: id,
    coverage: { ...GOOD, hasDischargeSummary: true },
    answerKey: { fingerprint: HEX, generatorVersion: "gen-1" },
  });
  const file = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      manifest: { schemaVersion: 1, notice: SYNTHETIC_NOTICE, testBillIds: [BILL_A, BILL_B] },
      bills: [entry(BILL_A), entry(BILL_B)],
      ...over,
    });

  it("reads a set into one POST body per bill", () => {
    const read = readSyntheticSet(file());
    expect(read.ok && read.bills.map((b) => b.testBillId)).toEqual([BILL_A, BILL_B]);
    expect(read.ok && read.bills[0]!.body).toMatchObject({
      source: "synthetic",
      testBillId: BILL_A,
    });
  });

  it.each([
    ["not JSON", "{", "internal.set.not-json"],
    ["an extra field", file({ extra: 1 }), "internal.set.shape"],
    [
      "another notice",
      file({ manifest: { schemaVersion: 1, notice: "real", testBillIds: [BILL_A] } }),
      "internal.set.notice",
    ],
    [
      "a repeated ID",
      file({
        manifest: { schemaVersion: 1, notice: SYNTHETIC_NOTICE, testBillIds: [BILL_A, BILL_A] },
      }),
      "internal.set.ids",
    ],
    ["a missing entry", file({ bills: [entry(BILL_A)] }), "internal.set.entries"],
    [
      "an entry not listed",
      file({ bills: [entry(BILL_A), entry("tbl_KKKKKKKKKKKKKKKKKKKKKK")] }),
      "internal.set.entries",
    ],
    [
      "a bad answer key",
      file({
        bills: [
          entry(BILL_A),
          { ...entry(BILL_B), answerKey: { fingerprint: "x", generatorVersion: "g" } },
        ],
      }),
      "internal.set.entries",
    ],
    [
      "bad coverage",
      file({
        bills: [
          entry(BILL_A),
          { ...entry(BILL_B), coverage: { ...GOOD, captureQuality: "digital" } },
        ],
      }),
      "internal.set.coverage",
    ],
    [
      "version 2",
      file({ manifest: { schemaVersion: 2, notice: SYNTHETIC_NOTICE, testBillIds: [] } }),
      "internal.set.shape",
    ],
  ])("refuses %s and sends nothing", (_name, text, problem) => {
    expect(readSyntheticSet(text)).toEqual({ ok: false, problem });
  });

  it("registers each bill in order, paced, and reports the count", async () => {
    const fake = fakeClient({
      "POST /test-bills": (o) =>
        ready({ testBillId: (o.body as { testBillId: string }).testBillId }, 201),
    });
    render(<SyntheticSetImport client={fake.client} onEnded={jest.fn()} pacer={new CallPacer()} />);
    fireEvent.change(screen.getByTestId("synthetic-set-file"), {
      target: { files: [textFile(file())] },
    });
    expect(await screen.findByTestId("synthetic-set-done")).toHaveTextContent(
      tf("internal.set.done", { of: 2 }),
    );
    expect(
      fake.callsOf("POST /test-bills").map((o) => (o.body as { testBillId: string }).testBillId),
    ).toEqual([BILL_A, BILL_B]);
  });

  it("stops at the first refusal and names the bill", async () => {
    const fake = fakeClient({
      "POST /test-bills": (_o, n) =>
        n === 1 ? ready({}, 201) : refused({ code: "VALIDATION_FAILED" }),
    });
    render(<SyntheticSetImport client={fake.client} onEnded={jest.fn()} />);
    fireEvent.change(screen.getByTestId("synthetic-set-file"), {
      target: { files: [textFile(file())] },
    });
    expect(await screen.findByTestId("synthetic-set-stopped")).toHaveTextContent(BILL_B);
    expect(screen.getByTestId("error-summary")).toBeInTheDocument();
  });

  it("waits a minute after a 429 and sends that bill again", async () => {
    const waits: number[] = [];
    const fake = fakeClient({
      "POST /test-bills": (_o, n) =>
        n === 1
          ? refused({ status: 429, code: "RATE_LIMITED", kind: "rate-limited" })
          : ready({}, 201),
    });
    render(
      <SyntheticSetImport
        client={fake.client}
        onEnded={jest.fn()}
        sleep={async (ms) => {
          waits.push(ms);
        }}
      />,
    );
    fireEvent.change(screen.getByTestId("synthetic-set-file"), {
      target: { files: [textFile(file())] },
    });
    expect(await screen.findByTestId("synthetic-set-done")).toBeInTheDocument();
    expect(waits).toEqual([60_000]);
    expect(fake.callsOf("POST /test-bills")).toHaveLength(3);
  });

  it("refuses a file over 4 MiB, an unreadable one, and a bad one, sending nothing", async () => {
    const fake = fakeClient({});
    render(<SyntheticSetImport client={fake.client} onEnded={jest.fn()} />);
    const input = screen.getByTestId("synthetic-set-file");
    const big = textFile("x");
    Object.defineProperty(big, "size", { value: MAX_SET_FILE_BYTES + 1 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(await screen.findByTestId("synthetic-set-problem")).toHaveTextContent(
      t("internal.set.too-large"),
    );
    const broken = textFile("x");
    Object.defineProperty(broken, "text", {
      configurable: true,
      value: () => Promise.reject(new Error("x")),
    });
    fireEvent.change(input, { target: { files: [broken] } });
    await waitFor(() =>
      expect(screen.getByTestId("synthetic-set-problem")).toHaveTextContent(
        t("internal.set.unreadable"),
      ),
    );
    fireEvent.change(input, { target: { files: [textFile("{")] } });
    await waitFor(() =>
      expect(screen.getByTestId("synthetic-set-problem")).toHaveTextContent(
        t("internal.set.not-json"),
      ),
    );
    expect(fake.calls).toHaveLength(0);
  });
});

function textFile(text: string): File {
  const file = new File([text], "set.json", { type: "application/json" });
  Object.defineProperty(file, "text", { configurable: true, value: () => Promise.resolve(text) });
  return file;
}

describe("AddTestBillPage", () => {
  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const fillCoverage = () => {
    choose(t("internal.add.format"), "pdf");
    choose(t("internal.add.quality"), "digital");
    choose(t("internal.add.indian-state"), "kerala");
    choose(t("internal.add.hospital-type"), "private");
    choose(t("internal.add.procedure"), "appendectomy");
    choose(t("internal.add.bill-type"), "final");
    choose(t("internal.add.discharge"), "yes");
  };
  const press = () => fireEvent.click(screen.getByRole("button", { name: t("internal.add.send") }));

  it("shows each field's problem and sends nothing", () => {
    const fake = fakeClient({});
    render(<AddTestBillPage staffId={OPS_ID} client={fake.client} />);
    press();
    expect(screen.getAllByTestId("field-problem").map((p) => p.textContent)).toContain(
      t("internal.add.need-source"),
    );
    expect(fake.calls).toHaveLength(0);
  });

  it("adds a synthetic bill and links to it", async () => {
    const fake = fakeClient({ "POST /test-bills": () => ready({ testBillId: BILL_A }, 201) });
    render(<AddTestBillPage staffId={OPS_ID} client={fake.client} />);
    fireEvent.click(screen.getByLabelText(t("internal.source.synthetic")));
    choose(t("internal.add.bill-id-label"), BILL_A);
    choose(t("internal.add.fingerprint-label"), HEX);
    choose(t("internal.add.version-label"), "gen-1");
    fillCoverage();
    press();
    expect(await screen.findByTestId("action-done")).toHaveTextContent(
      tf("internal.add.done", { id: BILL_A }),
    );
    expect(screen.getByRole("link", { name: t("internal.add.open") })).toHaveAttribute(
      "href",
      `/internal/test-set/bills/${BILL_A}`,
    );
  });

  it("shows the real-bill refusal text with the residency page, and keeps the form", async () => {
    const fake = fakeClient({
      "POST /test-bills": () => refused({ status: 403, code: "REAL_BILLS_NOT_ALLOWED" }),
    });
    render(<AddTestBillPage staffId={OPS_ID} client={fake.client} />);
    fireEvent.click(screen.getByLabelText(t("internal.source.consented")));
    expect(screen.getByLabelText(t("internal.add.collected-by"))).toHaveValue(OPS_ID);
    choose(t("internal.add.given-on"), "2026-11-30");
    choose(t("internal.add.reference"), "AB12CD34");
    fillCoverage();
    press();
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(
      errorText("REAL_BILLS_NOT_ALLOWED"),
    );
    expect(screen.getByTestId("add-residency").querySelector("a")).toHaveAttribute(
      "href",
      RESIDENCY_PAGE,
    );
    expect(screen.getByLabelText(t("internal.add.reference"))).toHaveValue("AB12CD34");
  });

  it("asks for an existing consent's ID when chosen", () => {
    render(<AddTestBillPage staffId={OPS_ID} client={fakeClient({}).client} />);
    fireEvent.click(screen.getByLabelText(t("internal.source.consented")));
    fireEvent.click(screen.getByLabelText(t("internal.add.consent-existing")));
    expect(screen.getByLabelText(t("internal.add.existing"))).toBeInTheDocument();
    expect(screen.queryByLabelText(t("internal.add.reference"))).not.toBeInTheDocument();
  });

  it("shows the session end", async () => {
    const fake = fakeClient({
      "POST /test-bills": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<AddTestBillPage staffId={OPS_ID} client={fake.client} />);
    fireEvent.click(screen.getByLabelText(t("internal.source.synthetic")));
    choose(t("internal.add.bill-id-label"), BILL_A);
    choose(t("internal.add.fingerprint-label"), HEX);
    choose(t("internal.add.version-label"), "gen-1");
    fillCoverage();
    press();
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});
