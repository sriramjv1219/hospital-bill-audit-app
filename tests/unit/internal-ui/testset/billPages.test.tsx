/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 33 and 34 (W11, W12; BR4.4; D4 item 2): the test-bill page with
// its facts, pages, uploader and links, a bill with no pages, and the identifier check with its
// confirmation and SAME_PERSON text. Synthetic rows only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { billPath } from "@/units/internal-ui/testset/bills";
import { IdentifierCheckPage } from "@/units/internal-ui/testset/IdentifierCheckPage";
import { TestBillPage } from "@/units/internal-ui/testset/TestBillPage";
import { pictureAddress } from "@/units/internal-ui/uploads/PagePicture";
import { t, tf } from "@/text/catalogue";
import { fakeClient, ready, refused } from "../fakeClient";
import { COVERAGE } from "./samples";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

// jsdom's Blob has no arrayBuffer(); the browser's does. Read it through FileReader here.
beforeAll(() => {
  Object.defineProperty(Blob.prototype, "arrayBuffer", {
    configurable: true,
    value(this: Blob) {
      return new Promise<ArrayBuffer>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(this);
      });
    },
  });
});

const ID = "tbl_LLLLLLLLLLLLLLLLLLLLLL";
const PAGE = billPath(ID);
const bill = (over: Record<string, unknown> = {}) => ({
  testBillId: ID,
  source: "consented",
  state: "awaiting-check",
  coverage: COVERAGE,
  registeredAt: "2026-12-01T10:00:00Z",
  pages: [],
  ...over,
});
const detail = (over: Record<string, unknown> = {}) =>
  fakeClient({ "GET /test-bills/{testBillId}": () => ready(bill(over)) });

describe("TestBillPage", () => {
  it("shows the facts, and a bill with no pages as such", async () => {
    render(
      <TestBillPage
        testBillId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        client={detail().client}
      />,
    );
    const facts = await screen.findByTestId("bill-facts");
    expect(facts).toHaveTextContent(ID);
    expect(facts).toHaveTextContent(t("internal.bill.no-pages"));
    expect(facts).toHaveTextContent(t("internal.state.awaiting-check"));
    expect(screen.queryByTestId("page-viewer")).not.toBeInTheDocument();
    // A domain admin gets no uploader.
    expect(screen.queryByTestId("uploader")).not.toBeInTheDocument();
  });

  it("offers ops the uploader while the bill takes pages, and says why uploads are closed (D4 item 2)", async () => {
    const fake = fakeClient({
      "GET /test-bills/{testBillId}": () => ready(bill()),
      "POST /test-bills/{testBillId}/uploads": () =>
        refused({ status: 403, code: "REAL_BILLS_NOT_ALLOWED" }),
    });
    render(<TestBillPage testBillId={ID} pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    const uploader = await screen.findByTestId("uploader");
    const pdf = new File([Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], "p.pdf");
    fireEvent.change(within(uploader).getByTestId("uploader-file"), { target: { files: [pdf] } });
    fireEvent.click(within(uploader).getByRole("button", { name: t("internal.upload.send") }));
    expect(await screen.findByTestId("uploads-closed")).toHaveTextContent(
      t("internal.upload.closed"),
    );
    expect(screen.getByTestId("bill-facts")).toHaveTextContent(t("internal.bill.no-pages"));
  });

  it("shows the pages of a bill awaiting the check and reloads after an upload", async () => {
    let reads = 0;
    const fake = fakeClient({
      "GET /test-bills/{testBillId}": () => {
        reads += 1;
        return ready(bill({ pages: reads === 1 ? [1] : [1, 2] }));
      },
      "POST /test-bills/{testBillId}/uploads": () =>
        ready({ uploadId: "upl_MMMMMMMMMMMMMMMMMMMMMM" }),
      "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": () => ready(undefined, 204),
      "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
        ready({ pageNumber: 2, sha256: "d".repeat(64) }),
    });
    render(<TestBillPage testBillId={ID} pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    expect(await screen.findByTestId("page-picture")).toHaveAttribute(
      "src",
      pictureAddress("test-bill", ID, 1),
    );
    expect(screen.getByLabelText(t("internal.upload.page-number"))).toHaveValue("2");
    fireEvent.change(screen.getByTestId("uploader-file"), {
      target: { files: [new File([Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])], "p.pdf")] },
    });
    fireEvent.click(screen.getByRole("button", { name: t("internal.upload.send") }));
    expect(await screen.findByTestId("bill-hashes")).toHaveTextContent("d".repeat(64));
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByRole("link", { name: t("internal.bill.check") })).toHaveAttribute(
      "href",
      billPath(ID, "identifier-check"),
    );
  });

  it("says a synthetic bill keeps its pages offline and takes no upload", async () => {
    render(
      <TestBillPage
        testBillId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        client={detail({ source: "synthetic", state: "in-set" }).client}
      />,
    );
    expect(await screen.findByTestId("bill-synthetic-pages")).toBeInTheDocument();
    expect(screen.queryByTestId("uploader")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("internal.bill.withdraw") })).toBeInTheDocument();
  });

  it("says when the answer cannot be read, and shows a failed read", async () => {
    const odd = fakeClient({ "GET /test-bills/{testBillId}": () => ready({ testBillId: "x" }) });
    const { unmount } = render(
      <TestBillPage testBillId={ID} pagePath={PAGE} roles={["ops"]} client={odd.client} />,
    );
    expect(await screen.findByTestId("bill-unreadable")).toBeInTheDocument();
    unmount();
    const gone = fakeClient({
      "GET /test-bills/{testBillId}": () => refused({ status: 404, code: "NOT_FOUND" }),
    });
    render(<TestBillPage testBillId={ID} pagePath={PAGE} roles={["ops"]} client={gone.client} />);
    expect(await screen.findByTestId("load-state-failed")).toHaveTextContent(t("error.not-found"));
  });
});

describe("IdentifierCheckPage", () => {
  const check = (
    answer: () => ReturnType<typeof ready>,
    over: Record<string, unknown> = { pages: [1, 2] },
  ) =>
    fakeClient({
      "GET /test-bills/{testBillId}": () => ready(bill(over)),
      "POST /test-bills/{testBillId}/identifier-check": answer,
    });
  const page = (fake: ReturnType<typeof check>) =>
    render(
      <IdentifierCheckPage
        testBillId={ID}
        pagePath={billPath(ID, "identifier-check")}
        client={fake.client}
      />,
    );

  it("shows the pages one by one with the question and two answers", async () => {
    const fake = check(() => ready({ state: "in-set" }));
    page(fake);
    expect(await screen.findByText(t("internal.check-id.question"))).toBeInTheDocument();
    expect(screen.getByTestId("page-picture")).toHaveAttribute(
      "alt",
      tf("internal.picture.alt", { page: 1, total: 2 }),
    );
    fireEvent.click(screen.getByRole("button", { name: t("internal.check-id.none") }));
    expect(await screen.findByTestId("check-done")).toHaveTextContent(
      t("internal.check-id.in-set"),
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/identifier-check")[0]!.body).toEqual({
      outcome: "no-identifier",
    });
  });

  it("asks to confirm Identifier found, then sends it and says the pages were deleted", async () => {
    const fake = check(() => ready({ state: "deleted" }));
    page(fake);
    fireEvent.click(await screen.findByRole("button", { name: t("internal.check-id.found") }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(t("internal.check-id.confirm-body"));
    expect(fake.callsOf("POST /test-bills/{testBillId}/identifier-check")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: t("internal.check-id.confirm") }));
    expect(await screen.findByTestId("check-done")).toHaveTextContent(
      t("internal.check-id.deleted"),
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/identifier-check")[0]!.body).toEqual({
      outcome: "identifier-found",
    });
  });

  it("cancelling the confirmation sends nothing", async () => {
    const fake = check(() => ready({ state: "deleted" }));
    page(fake);
    fireEvent.click(await screen.findByRole("button", { name: t("internal.check-id.found") }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.confirm.cancel") }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(fake.callsOf("POST /test-bills/{testBillId}/identifier-check")).toHaveLength(0);
  });

  it("shows the SAME_PERSON text to the person who redacted the bill", async () => {
    page(check(() => refused({ status: 409, code: "SAME_PERSON" })));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.check-id.none") }));
    expect(await screen.findByTestId("check-same-person")).toHaveTextContent(
      t("internal.check-id.same-person"),
    );
  });

  it("handles a bill with no pages and one not awaiting the check (D4 item 2)", async () => {
    const { unmount } = page(check(() => ready({}), { pages: [] }));
    expect(await screen.findByTestId("check-no-pages")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: t("internal.check-id.none") }),
    ).not.toBeInTheDocument();
    unmount();
    page(check(() => ready({}), { state: "in-set", pages: [1] }));
    expect(await screen.findByTestId("check-not-awaiting")).toBeInTheDocument();
  });

  it("shows the session end", async () => {
    page(check(() => refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" })));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.check-id.none") }));
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});
