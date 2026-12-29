/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 42 (W25; US7.1; BR12.1 to BR12.3, BR2.10; S24; AC7.1.4): the
// Discard dialog's three texts, confirm and cancel. Synthetic data only.
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import { DiscardButton } from "@/units/family-ui/shell/DiscardDialog";
import { FamilyFrame, offersDiscard } from "@/units/family-ui/shell/FamilyFrame";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

let mockPath = "/report";
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => mockPath,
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

class FakeBroadcast {
  static posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage(message: unknown) {
    FakeBroadcast.posted.push(message);
  }
  close() {}
}

let fake: FakeApi;
beforeEach(() => {
  mockPath = "/report";
  FakeBroadcast.posted = [];
  (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcast;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  });
  fake = new FakeApi()
    .on("DELETE /api/session", { status: 202, body: { deleted: true } })
    .install();
});
afterEach(() => {
  fake.restore();
  delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
});

function open(state: "none" | "unsaved" | "saved", replace = jest.fn()) {
  const report = fullReport();
  renderScreen(<DiscardButton testId="x-discard" />, {
    replace,
    actions:
      state === "none"
        ? []
        : [
            { type: "report", report },
            ...(state === "saved" ? [{ type: "saved" as const, revision: report.revision }] : []),
          ],
  });
  fireEvent.click(screen.getByTestId("x-discard"));
  return replace;
}

describe("the Discard dialog (S24)", () => {
  it("asks the one question when there is no full report", async () => {
    open("none");
    expect(await screen.findByTestId("x-discard-dialog-text")).toHaveTextContent(
      TEXT["family.session.discard-question"],
    );
    expect(screen.queryByTestId("x-discard-dialog-save-download-pdf")).toBeNull();
    expect(screen.queryByTestId("x-discard-dialog-saved")).toBeNull();
  });

  it("adds the unsaved line and Download first for an unsaved report", async () => {
    open("unsaved");
    expect(await screen.findByTestId("x-discard-dialog-text")).toHaveTextContent(
      TEXT["family.session.discard-unsaved"],
    );
    expect(screen.getByTestId("x-discard-dialog-save-download-pdf")).toHaveTextContent(
      TEXT["family.session.download-first"],
    );
  });

  it("says the saved copy stays for a saved report", async () => {
    open("saved");
    expect(await screen.findByTestId("x-discard-dialog-saved")).toHaveTextContent(
      TEXT["family.session.discard-saved"],
    );
  });

  it("starts with focus on Cancel; cancel sends nothing", async () => {
    const replace = open("unsaved");
    const cancel = await screen.findByTestId("x-discard-dialog-cancel");
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByTestId("x-discard-dialog")).toBeNull());
    expect(fake.requests).toHaveLength(0);
    expect(replace).not.toHaveBeenCalled();
  });

  it("confirm deletes, posts 'ended' once and ends with the Discarded view", async () => {
    const replace = open("saved");
    fireEvent.click(await screen.findByTestId("x-discard-dialog-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=discarded"));
    expect(fake.sent("DELETE", "/api/session")).toHaveLength(1);
    expect(FakeBroadcast.posted).toEqual(["ended"]);
  });

  it("`deleted` false gives the being-deleted view; a failure stays open and posts nothing", async () => {
    fake.on("DELETE /api/session", [
      failWith(503, "STORE_UNAVAILABLE"),
      { status: 202, body: { deleted: false } },
    ]);
    const replace = open("none");
    fireEvent.click(await screen.findByTestId("x-discard-dialog-confirm"));
    expect(await screen.findByTestId("x-discard-dialog-failed")).toBeInTheDocument();
    expect(FakeBroadcast.posted).toEqual([]);
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("x-discard-dialog-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=discarded-deleting"));
  });
});

describe("the header's Discard (W25)", () => {
  it("is offered from /consent on, but not on / or the full-screen desk summary", () => {
    expect(offersDiscard("/")).toBe(false);
    expect(offersDiscard("/report/desk-summary")).toBe(false);
    for (const at of ["/consent", "/upload", "/progress", "/confirm", "/report", "/finish"]) {
      expect(offersDiscard(at)).toBe(true);
    }
  });

  it("draws in the frame inside the provider", () => {
    renderScreen(
      <FamilyFrame>
        <p>synthetic</p>
      </FamilyFrame>,
    );
    expect(screen.getByTestId("shell-discard")).toHaveTextContent(TEXT["family.shell.discard"]);
  });
});
