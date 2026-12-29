/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 25 (W4 to W11; US2.2, US2.10, US6.7; BR4.1, BR4.7 to BR4.14; S6,
// S6a, S8, S40): M3 against a fake family API, with the tab's real upload engine. Synthetic files
// only; the made-up PDF bytes never leave the test.
import "@testing-library/jest-dom";
import { subtle } from "node:crypto";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TEXT, tf } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { UploadScreen, checkBlocker, modeOf } from "@/units/family-ui/screens/upload/UploadScreen";
import { statusText, sizeText, typeLabelKey } from "@/units/family-ui/screens/upload/FileRow";
import { itemLabelKey, promptText } from "@/units/family-ui/screens/upload/UploadParts";
import { FakeApi, failWith, renderScreen, type Request } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/upload",
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, prefetch: _p, children, ...rest }: Record<string, unknown>) => {
    void _p;
    return (
      <a href={href as string} {...(rest as Record<string, string>)}>
        {children as React.ReactNode}
      </a>
    );
  },
}));

// jsdom gives `crypto.getRandomValues` but no `crypto.subtle`; the browser has both.
if (!globalThis.crypto.subtle) {
  Object.defineProperty(globalThis.crypto, "subtle", { value: subtle, configurable: true });
}
// jsdom's Blob has no arrayBuffer(); the browser's does. Read it through FileReader here.
if (typeof Blob.prototype.arrayBuffer !== "function") {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}

interface Listed {
  fileId: string;
  uploadState: string;
  sizeBytes: number;
  documentType: string;
  pageCount?: number;
  attemptsLeft?: number;
  documentId?: string;
}

const RUNNING = {
  jobState: "running",
  steps: [],
  reportReady: false,
  tooLong: false,
  firstLookReady: false,
  failedPages: 0,
};

function checklist(over: Record<string, unknown> = {}) {
  return {
    status: 200,
    body: {
      billStage: "at-discharge",
      present: [],
      missing: ["final-bill"],
      optional: [],
      pagePrompts: [],
      ...over,
    },
  };
}

/** A fake API whose upload routes follow the files announced and completed. */
function uploadApi(listing: Listed[] = []): FakeApi {
  const fake = new FakeApi();
  let next = 0;
  fake
    .on("GET /api/checklist", checklist())
    .on("GET /api/uploads", () => ({ status: 200, body: { files: listing } }))
    .on("GET /api/progress", failWith(404, "NOT_FOUND"))
    .on("POST /api/uploads", (r: Request) => {
      next += 1;
      const fileId = `fil_${next}`;
      listing.push({
        fileId,
        uploadState: "receiving",
        sizeBytes: (r.body as { sizeBytes: number }).sizeBytes,
        documentType: "unclassified-bill",
      });
      fake.on(`HEAD /api/uploads/${fileId}`, { status: 200, headers: { "upload-offset": "0" } });
      fake.on(`PATCH /api/uploads/${fileId}`, { status: 204 });
      fake.on(`POST /api/uploads/${fileId}/complete`, () => {
        Object.assign(
          listing.find((f) => f.fileId === fileId)!,
          {
            uploadState: "complete",
            pageCount: 3,
            documentType: "final-bill",
            documentId: "doc_1",
          },
        );
        return { status: 202 };
      });
      fake.on(`DELETE /api/uploads/${fileId}`, () => {
        listing.splice(
          listing.findIndex((f) => f.fileId === fileId),
          1,
        );
        return { status: 204 };
      });
      return { status: 201, body: { fileId, chunkSize: 4_194_304 } };
    });
  return fake;
}

function pdf(name = "synthetic-bill.pdf") {
  return new File([new Uint8Array([37, 80, 68, 70, 45, 49])], name, { type: "application/pdf" });
}

function choose(files: File[]) {
  fireEvent.change(screen.getByTestId("upload-file-input"), { target: { files } });
}

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
});
afterEach(() => fake?.restore());

describe("the upload screen's small rules", () => {
  it("chooses the mode from the progress answer (BR4.14; S40)", () => {
    expect(modeOf(undefined)).toBe("first");
    expect(modeOf(RUNNING as never)).toBe("running");
    expect(modeOf({ ...RUNNING, reportReady: true } as never)).toBe("adding");
  });

  it("says what 'Check my bill' still needs (BR4.12)", () => {
    expect(checkBlocker([])).toBe(TEXT["family.upload.need-bill"]);
    const done = {
      localKey: "a",
      sizeBytes: 1,
      status: { kind: "done", pages: 1, type: "x" },
    } as const;
    const sending = {
      localKey: "b",
      sizeBytes: 1,
      status: { kind: "sending", percent: 5 },
    } as const;
    expect(checkBlocker([done, sending])).toBe(tf("family.upload.still-uploading", { count: 1 }));
    expect(checkBlocker([done])).toBeUndefined();
  });

  it("writes each row state in words", () => {
    const row = (status: object) => ({ localKey: "k", sizeBytes: 2_400_000, status }) as never;
    expect(statusText(row({ kind: "queued" }), true)).toBe(TEXT["family.upload.row.hashing"]);
    expect(statusText(row({ kind: "sending", percent: 40 }), true)).toContain("40");
    expect(statusText(row({ kind: "paused" }), false)).toBe(
      TEXT["family.upload.row.paused-offline"],
    );
    expect(statusText(row({ kind: "paused" }), true)).toBe(TEXT["family.upload.row.paused"]);
    expect(statusText(row({ kind: "failed" }), true)).toBe(TEXT["family.upload.failed"]);
    expect(statusText(row({ kind: "unfinished" }), true)).toContain(sizeText(2_400_000));
    expect(statusText(row({ kind: "splitting" }), true)).toBe(TEXT["family.upload.row.splitting"]);
    expect(statusText(row({ kind: "locked" }), true)).toBe(TEXT["family.upload.locked"]);
    expect(statusText(row({ kind: "done", pages: 1, type: "x" }), true)).toContain(
      TEXT["family.upload.row.one-page"],
    );
    expect(statusText(row({ kind: "released", pages: 0, type: "x" }), true)).toBe(
      TEXT["family.upload.row.released"],
    );
    expect(statusText(row({ kind: "refused", code: "LIMIT_FILE_SIZE" }), true)).toBe(
      TEXT["family.upload.error.limit-file-size"],
    );
    expect(sizeText(1)).toBe(tf("family.upload.size-mb", { size: 1 }));
    expect(typeLabelKey("not-a-type")).toBe("family.upload.type.unclassified-bill");
    expect(itemLabelKey("itemised-bill")).toBe("family.upload.item.itemised-bill");
    expect(itemLabelKey("final-bill")).toBe("family.upload.type.final-bill");
  });

  it("names the document and page of each prompt", () => {
    const rows = [
      {
        localKey: "k",
        sizeBytes: 1,
        documentId: "doc_1",
        documentType: "pharmacy-bill",
        status: { kind: "done", pages: 2, type: "pharmacy-bill" },
      },
    ] as never;
    const base = { documentId: "doc_1", pageNumber: 2 };
    expect(promptText({ ...base, prompt: "unreadable" } as never, rows)).toContain("2");
    expect(
      promptText({ ...base, prompt: "missing-page", missingPageNumbers: [3, 4] } as never, rows),
    ).toContain("3, 4");
    expect(
      promptText({ ...base, prompt: "out-of-order", orderUsed: [2, 1] } as never, rows),
    ).toContain("2, 1");
    expect(promptText({ ...base, prompt: "duplicate-page" } as never, rows)).toContain("2");
    expect(promptText({ ...base, prompt: "confirm-type" } as never, rows)).toBeTruthy();
    expect(promptText({ ...base, prompt: "summary-bill" } as never, rows)).toBe(
      TEXT["family.upload.prompt.summary-bill"],
    );
    expect(promptText({ ...base, prompt: "not-a-hospital-document" } as never, rows)).toBe(
      TEXT["family.upload.prompt.not-hospital"],
    );
  });
});

describe("M3 upload", () => {
  it("sends a chosen file, announces it and starts the check (happy path)", async () => {
    fake = uploadApi().install();
    fake.on("POST /api/processing", { status: 202 });
    let journey: JourneyContextValue | undefined;
    renderScreen(<UploadScreen />, { onJourney: (j) => (journey = j) });
    await waitFor(() => expect(screen.getByTestId("upload-stage-at-discharge")).toBeChecked());
    expect(screen.getByTestId("upload-deleted-note")).toHaveTextContent(
      TEXT["family.upload.deleted-note"],
    );
    choose([pdf()]);
    const row = await screen.findByTestId("upload-row");
    expect(within(row).getByTestId("upload-row-name")).toHaveTextContent("synthetic-bill.pdf");
    await waitFor(() => expect(row).toHaveAttribute("data-state", "done"));
    await waitFor(() =>
      expect(within(row).getByTestId("upload-row-state")).toHaveTextContent(
        TEXT["family.upload.row.received"],
      ),
    );
    expect(screen.getByTestId("upload-announce")).toHaveTextContent(
      tf("family.upload.announce.done", { name: "synthetic-bill.pdf" }),
    );
    expect(fake.sent("POST", "/api/uploads")[0]!.body).toMatchObject({
      fileName: "synthetic-bill.pdf",
      sizeBytes: 6,
      mediaType: "application/pdf",
    });
    expect(fake.sent("GET", "/api/checklist").length).toBeGreaterThanOrEqual(2);
    expect(journey!.state.checkFileIds).toEqual(["fil_1"]);

    fireEvent.click(screen.getByTestId("upload-start-check"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/progress"));
    expect(fake.sent("POST", "/api/processing")).toHaveLength(1);
  });

  it("asks 'When are you checking?' before any file (BR4.1)", async () => {
    fake = uploadApi().install();
    fake
      .on("GET /api/checklist", [checklist({ billStage: undefined }), checklist()])
      .on("PUT /api/case/bill-stage", { status: 204 });
    renderScreen(<UploadScreen />);
    const choose = await screen.findByTestId("upload-choose-files");
    await waitFor(() => expect(choose).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("upload-stage-first")).toBeInTheDocument();
    fireEvent.click(choose);
    expect(await screen.findByTestId("upload-message")).toHaveTextContent(
      TEXT["family.upload.stage-first"],
    );
    fireEvent.click(screen.getByTestId("upload-stage-at-discharge"));
    await waitFor(() =>
      expect(screen.getByTestId("upload-choose-files")).not.toHaveAttribute("aria-disabled"),
    );
    expect(fake.sent("PUT", "/api/case/bill-stage")[0]!.body).toEqual({
      billStage: "at-discharge",
    });
  });

  it("shows the stay answer's failure, and goes to /consent when a gate is closed", async () => {
    fake = uploadApi().install();
    fake
      .on("GET /api/checklist", checklist({ billStage: undefined }))
      .on("PUT /api/case/bill-stage", [
        failWith(500, "INTERNAL"),
        failWith(403, "GATE_NOT_PASSED"),
      ]);
    renderScreen(<UploadScreen />, { actions: [{ type: "notice-seen" }] });
    fireEvent.click(await screen.findByTestId("upload-stage-still-in-hospital"));
    expect(await screen.findByTestId("upload-message")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("upload-stage-already-paid"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/consent"));
  });

  it("opens the camera tips once and remembers 'Don't show these tips again'", async () => {
    fake = uploadApi().install();
    let journey: JourneyContextValue | undefined;
    renderScreen(<UploadScreen />, { onJourney: (j) => (journey = j) });
    await waitFor(() => expect(screen.getByTestId("upload-stage-at-discharge")).toBeChecked());
    fireEvent.click(screen.getByTestId("upload-take-photo"));
    expect(await screen.findByTestId("upload-camera-tips")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("upload-tips-hide"));
    expect(journey!.state.cameraTipsHidden).toBe(true);
    const cameraClick = jest.spyOn(screen.getByTestId("upload-camera-input"), "click");
    fireEvent.click(screen.getByTestId("upload-open-camera"));
    expect(cameraClick).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("upload-camera-tips")).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId("upload-take-photo"));
    expect(cameraClick).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("upload-camera-tips")).not.toBeInTheDocument();
  });

  it("draws files from the listing after a reload, with type and pages (S6)", async () => {
    fake = uploadApi([
      {
        fileId: "fil_old",
        uploadState: "complete",
        sizeBytes: 9,
        documentType: "pharmacy-bill",
        pageCount: 2,
      },
    ]).install();
    renderScreen(<UploadScreen />);
    const row = await screen.findByTestId("upload-row");
    expect(within(row).getByTestId("upload-row-name")).toHaveTextContent(
      TEXT["family.upload.type.pharmacy-bill"],
    );
    expect(within(row).getByTestId("upload-row-state")).toHaveTextContent(
      tf("family.upload.row.pages", { count: 2 }),
    );
    fireEvent.click(within(row).getByTestId("upload-type-change"));
    fake.on("PUT /api/uploads/fil_old/type", { status: 204 });
    fireEvent.change(within(row).getByTestId("upload-type-select"), {
      target: { value: "final-bill" },
    });
    await waitFor(() => expect(fake.sent("PUT", "/api/uploads/fil_old/type")).toHaveLength(1));
    expect(fake.sent("PUT", "/api/uploads/fil_old/type")[0]!.body).toEqual({
      documentType: "final-bill",
      scope: "document",
    });
  });

  it("asks for an unfinished file again (S6a)", async () => {
    fake = uploadApi([
      {
        fileId: "fil_u",
        uploadState: "receiving",
        sizeBytes: 3_000_000,
        documentType: "unclassified-bill",
      },
    ]).install();
    renderScreen(<UploadScreen />);
    expect(await screen.findByTestId("upload-unfinished-notice")).toBeInTheDocument();
    expect(screen.getByTestId("upload-row")).toHaveAttribute("data-state", "unfinished");
  });

  it("asks for a locked PDF's password and empties it after each try (S8)", async () => {
    fake = uploadApi([
      {
        fileId: "fil_l",
        uploadState: "locked",
        sizeBytes: 9,
        documentType: "final-bill",
        attemptsLeft: 3,
      },
    ]).install();
    fake.on("POST /api/uploads/fil_l/password", () => {
      fake.on("GET /api/uploads", {
        status: 200,
        body: {
          files: [
            {
              fileId: "fil_l",
              uploadState: "locked",
              sizeBytes: 9,
              documentType: "final-bill",
              attemptsLeft: 2,
            },
          ],
        },
      });
      return failWith(422, "PASSWORD_WRONG");
    });
    renderScreen(<UploadScreen />);
    const field = (await screen.findByTestId("upload-password")) as HTMLInputElement;
    expect(screen.getByTestId("upload-attempts-left")).toHaveTextContent(
      tf("family.upload.attempts-left", { count: 3 }),
    );
    fireEvent.click(screen.getByTestId("upload-password-open"));
    expect(await screen.findByText(TEXT["family.upload.password-needed"])).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "synthetic-guess" } });
    fireEvent.click(screen.getByTestId("upload-password-open"));
    expect(await screen.findByText(TEXT["error.password-wrong"])).toBeInTheDocument();
    expect((screen.getByTestId("upload-password") as HTMLInputElement).value).toBe("");
    await waitFor(() =>
      expect(screen.getByTestId("upload-attempts-left")).toHaveTextContent(
        tf("family.upload.attempts-left", { count: 2 }),
      ),
    );
    expect(fake.sent("POST", "/api/uploads/fil_l/password")[0]!.body).toEqual({
      password: "synthetic-guess",
    });
  });

  it("offers 'Back to your report' in adding mode and 'See progress' while the first run goes (S40)", async () => {
    fake = uploadApi().install();
    fake
      .on("GET /api/progress", {
        status: 200,
        body: { ...RUNNING, jobState: "completed", reportReady: true },
      })
      .on("GET /api/report", failWith(500, "INTERNAL"));
    const first = renderScreen(<UploadScreen />);
    expect(await screen.findByTestId("upload-back-to-report")).toHaveAttribute("href", "/report");
    expect(screen.queryByTestId("upload-start-check")).not.toBeInTheDocument();
    first.unmount();
    fake.on("GET /api/progress", { status: 200, body: RUNNING });
    renderScreen(<UploadScreen />);
    expect(await screen.findByTestId("upload-being-checked")).toHaveTextContent(
      TEXT["family.upload.being-checked"],
    );
    expect(screen.getByTestId("upload-see-progress")).toHaveAttribute("href", "/progress");
  });

  it("shows a load failure with 'Try again' and reads again", async () => {
    fake = uploadApi().install();
    fake.on("GET /api/checklist", [failWith(500, "INTERNAL"), checklist()]);
    renderScreen(<UploadScreen />);
    expect(await screen.findByTestId("upload-load-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("upload-try-again"));
    await waitFor(() => expect(screen.queryByTestId("upload-load-failed")).not.toBeInTheDocument());
    expect(await screen.findByTestId("upload-checklist")).toBeInTheDocument();
  });

  it("goes to /consent when the checklist says a gate is closed", async () => {
    fake = uploadApi().install();
    fake.on("GET /api/checklist", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<UploadScreen />, { actions: [{ type: "notice-seen" }] });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/consent"));
  });

  it("says what is missing before 'Check my bill' sends, and handles its refusals", async () => {
    fake = uploadApi([
      {
        fileId: "fil_d",
        uploadState: "complete",
        sizeBytes: 9,
        documentType: "final-bill",
        pageCount: 1,
      },
    ]).install();
    fake.on("POST /api/processing", [
      failWith(422, "VALIDATION_FAILED"),
      failWith(500, "INTERNAL"),
      failWith(409, "JOB_RUNNING"),
    ]);
    renderScreen(<UploadScreen />);
    await screen.findByTestId("upload-row");
    fireEvent.click(screen.getByTestId("upload-start-check"));
    expect(await screen.findByTestId("upload-message")).toHaveTextContent(
      TEXT["family.upload.no-page"],
    );
    fireEvent.click(screen.getByTestId("upload-start-check"));
    await waitFor(() =>
      expect(screen.getByTestId("upload-message")).not.toHaveTextContent(
        TEXT["family.upload.no-page"],
      ),
    );
    fireEvent.click(screen.getByTestId("upload-start-check"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/progress"));
  });

  it("says the bill is needed when nothing was received", async () => {
    fake = uploadApi().install();
    renderScreen(<UploadScreen />);
    await screen.findByTestId("upload-checklist");
    fireEvent.click(screen.getByTestId("upload-start-check"));
    expect(await screen.findByTestId("upload-message")).toHaveTextContent(
      TEXT["family.upload.need-bill"],
    );
    expect(fake.sent("POST", "/api/processing")).toHaveLength(0);
  });

  it("removes a row with DELETE, and keeps it with a message when that fails", async () => {
    fake = uploadApi([
      {
        fileId: "fil_r",
        uploadState: "complete",
        sizeBytes: 9,
        documentType: "final-bill",
        pageCount: 1,
      },
    ]).install();
    fake.on("DELETE /api/uploads/fil_r", [failWith(500, "INTERNAL"), { status: 204 }]);
    renderScreen(<UploadScreen />);
    fireEvent.click(await screen.findByTestId("upload-row-remove"));
    expect(await screen.findByTestId("upload-message")).toBeInTheDocument();
    expect(screen.getByTestId("upload-row")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("upload-row-remove"));
    await waitFor(() => expect(screen.queryByTestId("upload-row")).not.toBeInTheDocument());
  });

  it("shows page prompts with one call each", async () => {
    fake = uploadApi([
      {
        fileId: "fil_p",
        uploadState: "complete",
        sizeBytes: 9,
        documentType: "final-bill",
        pageCount: 2,
        documentId: "doc_p",
      },
    ]).install();
    fake
      .on(
        "GET /api/checklist",
        checklist({
          pagePrompts: [
            { documentId: "doc_p", pageId: "pag_1", pageNumber: 2, prompt: "unreadable" },
            { documentId: "doc_p", fileId: "fil_p", prompt: "not-a-hospital-document" },
          ],
        }),
      )
      .on("POST /api/pages/pag_1/skip", { status: 204 })
      .on("POST /api/uploads/fil_p/keep", { status: 204 });
    renderScreen(<UploadScreen />);
    fireEvent.click(await screen.findByTestId("upload-prompt-skip"));
    await waitFor(() => expect(fake.sent("POST", "/api/pages/pag_1/skip")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("upload-prompt-keep"));
    await waitFor(() => expect(fake.sent("POST", "/api/uploads/fil_p/keep")).toHaveLength(1));
  });

  it("shows the beta reference codes once a file completes, behind the beta switch", async () => {
    fake = uploadApi().install();
    fake
      .on("GET /api/beta/reference-codes", {
        status: 200,
        body: { referenceCodes: ["HBC-TEST-0001"] },
      })
      .on("POST /api/beta/reference-codes/shown", { status: 204 });
    renderScreen(<UploadScreen />, { actions: [{ type: "beta-agreed", agreed: true }] });
    await waitFor(() => expect(screen.getByTestId("upload-stage-at-discharge")).toBeChecked());
    choose([pdf("b.pdf")]);
    expect(await screen.findByTestId("upload-beta-codes")).toHaveTextContent("HBC-TEST-0001");
    await waitFor(() =>
      expect(fake.sent("POST", "/api/beta/reference-codes/shown")).toHaveLength(1),
    );
  });

  it("tells the online state of paused rows", async () => {
    fake = uploadApi().install();
    renderScreen(<UploadScreen />);
    await screen.findByTestId("upload-checklist");
    act(() => {
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
      window.dispatchEvent(new Event("offline"));
    });
    act(() => {
      Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByTestId("upload-add")).toBeInTheDocument();
  });
});
