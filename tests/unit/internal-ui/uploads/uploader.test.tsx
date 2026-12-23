/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 33 (W11, W12, W14; BR1.6; D4 item 2): the uploader's states and
// the page pictures (lazy, shown page and neighbours only, no download link). Made-up bytes only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CallPacer } from "@/units/internal-ui/api/callPacer";
import {
  ChunkedUploader,
  nextFreePage,
  progressText,
  RESIDENCY_PAGE,
} from "@/units/internal-ui/uploads/ChunkedUploader";
import { PagePicture, PageViewer, pictureAddress } from "@/units/internal-ui/uploads/PagePicture";
import type { PageSource } from "@/units/internal-ui/uploads/uploadFile";
import { t, tf } from "@/text/catalogue";
import { fakeClient, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const BILL = "tbl_FFFFFFFFFFFFFFFFFFFFFF";
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];
const sourceOf =
  (head: number[] = PDF) =>
  (file: File): PageSource => ({
    size: file.size,
    read: async (start, end) => {
      const out = new Uint8Array(end - start);
      for (let i = start; i < end && i < head.length; i += 1) out[i - start] = head[i]!;
      return out;
    },
  });
const pick = (bytes = 20) =>
  fireEvent.change(screen.getByTestId("uploader-file"), {
    target: { files: [new File([new Uint8Array(bytes)], "page.pdf")] },
  });
const send = () => fireEvent.click(screen.getByRole("button", { name: t("internal.upload.send") }));
const noWait = async () => undefined;

const happy = () =>
  fakeClient({
    "POST /test-bills/{testBillId}/uploads": () =>
      ready({ uploadId: "upl_GGGGGGGGGGGGGGGGGGGGGG" }, 201),
    "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": () => ready(undefined, 204),
    "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
      ready({ pageNumber: 3, sha256: "b".repeat(64) }),
  });

describe("ChunkedUploader", () => {
  it("starts at the first free page number and needs a file first", () => {
    const fake = happy();
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[1, 2]}
        onUploaded={jest.fn()}
        client={fake.client}
      />,
    );
    expect(screen.getByLabelText(t("internal.upload.page-number"))).toHaveValue("3");
    expect(screen.getByRole("button", { name: t("internal.upload.send") })).toBeDisabled();
    expect(screen.getByTestId("uploader-disabled-reason")).toHaveTextContent(
      t("internal.upload.choose-first"),
    );
    expect(nextFreePage([])).toBe(1);
    expect(nextFreePage(Array.from({ length: 60 }, (_, i) => i + 1))).toBe(1);
  });

  it("uploads the chosen file and tells the page its number and SHA-256", async () => {
    const fake = happy();
    const onUploaded = jest.fn();
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[1, 2]}
        onUploaded={onUploaded}
        client={fake.client}
        sleep={noWait}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    await waitFor(() =>
      expect(onUploaded).toHaveBeenCalledWith({ pageNumber: 3, sha256: "b".repeat(64) }),
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/uploads")[0]!.body).toMatchObject({
      pageNumber: 3,
    });
  });

  it("only digits go in the page number", () => {
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={happy().client}
      />,
    );
    const input = screen.getByLabelText(t("internal.upload.page-number"));
    fireEvent.change(input, { target: { value: "1a2b3" } });
    expect(input).toHaveValue("12");
  });

  it("says page uploads are closed, with the residency page, on REAL_BILLS_NOT_ALLOWED (D4 item 2)", async () => {
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        refused({ status: 403, code: "REAL_BILLS_NOT_ALLOWED" }),
    });
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={fake.client}
        sleep={noWait}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    expect(await screen.findByTestId("uploads-closed")).toHaveTextContent(
      t("internal.upload.closed"),
    );
    expect(screen.getByRole("link", { name: t("internal.upload.residency-link") })).toHaveAttribute(
      "href",
      RESIDENCY_PAGE,
    );
  });

  it("hides the residency link from a viewer who cannot open it", async () => {
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        refused({ status: 403, code: "REAL_BILLS_NOT_ALLOWED" }),
    });
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        canSeeResidency={false}
        client={fake.client}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    await screen.findByTestId("uploads-closed");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("refuses a file that is not a PDF or PNG in the browser and sends nothing", async () => {
    const fake = happy();
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={fake.client}
        sourceOf={sourceOf([0xff, 0xd8, 0xff])}
      />,
    );
    pick();
    send();
    expect(await screen.findByTestId("uploader-local")).toHaveTextContent(
      t("internal.upload.wrong-type"),
    );
    expect(fake.calls).toHaveLength(0);
  });

  it("shows another refusal with its catalogue text", async () => {
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () => refused({ code: "NOT_FOUND", status: 404 }),
    });
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={fake.client}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(t("error.not-found"));
  });

  it("shows the session end when the session has ended", async () => {
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={fake.client}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });

  it("shows its progress while sending, once per call", async () => {
    let release: () => void = () => undefined;
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        new Promise((resolve) => {
          release = () => resolve(ready({ uploadId: "upl_GGGGGGGGGGGGGGGGGGGGGG" }));
        }),
      "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": () => ready(undefined, 204),
      "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
        ready({ pageNumber: 1, sha256: "c".repeat(64) }),
    });
    render(
      <ChunkedUploader
        testBillId={BILL}
        pagePath="/p"
        taken={[]}
        onUploaded={jest.fn()}
        client={fake.client}
        pacer={new CallPacer()}
        sourceOf={sourceOf()}
      />,
    );
    pick();
    send();
    expect(await screen.findByTestId("uploader-progress")).toHaveTextContent(
      t("internal.upload.opening"),
    );
    expect(screen.getByRole("button", { name: t("internal.sending") })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByTestId("uploader-progress")).not.toBeInTheDocument());
  });

  it("words every progress step", () => {
    expect(progressText({ step: "sending", chunk: 2, of: 6 })).toBe(
      tf("internal.upload.sending", { chunk: 2, of: 6 }),
    );
    expect(progressText({ step: "resending", chunk: 2, attempt: 1 })).toContain("2");
    expect(progressText({ step: "paused" })).toBe(t("internal.upload.paused"));
    expect(progressText({ step: "completing" })).toBe(t("internal.upload.completing"));
  });
});

describe("page pictures", () => {
  it("draws one lazy picture with its page text and no download link", () => {
    render(<PagePicture src="/internal/api/x" page={2} total={5} />);
    const img = screen.getByRole("img", {
      name: tf("internal.picture.alt", { page: 2, total: 5 }),
    });
    expect(img).toHaveAttribute("loading", "lazy");
    expect(img).toHaveAttribute("src", "/internal/api/x");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("addresses the bill's own and the quarantine page routes", () => {
    expect(pictureAddress("test-bill", BILL, 3)).toBe(`/internal/api/test-bills/${BILL}/pages/3`);
    expect(pictureAddress("quarantine", BILL, 1)).toBe(`/internal/api/quarantine/${BILL}/pages/1`);
  });

  it("shows the shown page and its neighbours only, and pages by buttons and arrow keys", () => {
    const onShow = jest.fn();
    const { rerender } = render(
      <PageViewer
        source="test-bill"
        testBillId={BILL}
        pages={[1, 2, 3, 4, 5]}
        shown={2}
        onShow={onShow}
      />,
    );
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs.sort()).toEqual([2, 3, 4].map((n) => pictureAddress("test-bill", BILL, n)).sort());
    fireEvent.click(screen.getByRole("button", { name: t("internal.picture.next") }));
    expect(onShow).toHaveBeenLastCalledWith(3);
    fireEvent.keyDown(screen.getByRole("group"), { key: "ArrowLeft" });
    expect(onShow).toHaveBeenLastCalledWith(1);
    rerender(
      <PageViewer source="test-bill" testBillId={BILL} pages={[1, 2]} shown={0} onShow={onShow} />,
    );
    expect(screen.getByRole("button", { name: t("internal.picture.previous") })).toBeDisabled();
    expect(document.querySelectorAll("img")).toHaveLength(2);
  });

  it("zooms the shown page", () => {
    render(
      <PageViewer source="test-bill" testBillId={BILL} pages={[1]} shown={0} onShow={jest.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "200%" }));
    expect(screen.getByTestId("page-picture")).toHaveClass("w-[200%]");
    expect(screen.getByRole("button", { name: "200%" })).toHaveAttribute("aria-pressed", "true");
  });

  it("says when there is no page to show", () => {
    render(
      <PageViewer source="test-bill" testBillId={BILL} pages={[]} shown={0} onShow={jest.fn()} />,
    );
    expect(screen.getByTestId("page-viewer-empty")).toHaveTextContent(t("internal.picture.none"));
  });
});
