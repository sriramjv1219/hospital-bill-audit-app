/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 25 (W8): the overdue list with links to the edit pages, and the
// rule tools (declaration sync and the snapshot download, each with step-up). Synthetic data only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { editAddress, OverduePage, overdueRowsOf } from "@/units/internal-ui/rules/OverduePage";
import {
  attachmentName,
  RuleToolsPage,
  SNAPSHOT_ACTION,
  SYNC_ACTION,
  syncLine,
  TOOLS_PATH,
} from "@/units/internal-ui/rules/RuleToolsPage";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

const overdue = (itemType: string, itemKey: string, reason = "review-date-passed") => ({
  itemType,
  itemKey,
  revision: 2,
  owner: OPS_ID,
  reviewDate: "2026-01-01",
  reason,
});

describe("overdue", () => {
  it("links each item to the page where it is edited", () => {
    expect(editAddress({ itemType: "check", itemKey: "chk_los-01" })).toBe(
      "/internal/rules/checks/chk_los-01",
    );
    expect(editAddress({ itemType: "check", itemKey: "bad key" })).toBeUndefined();
    expect(editAddress({ itemType: "reference-item", itemKey: "gst-rate/k1" })).toBe(
      "/internal/rules/reference-items?list=gst-rate",
    );
    expect(editAddress({ itemType: "reference-item", itemKey: "../x/y" })).toBeUndefined();
    expect(editAddress({ itemType: "catalogue-entry", itemKey: "c" })).toBe(
      "/internal/rules/catalogue",
    );
    expect(editAddress({ itemType: "labelling-settings", itemKey: "settings" })).toBe(
      "/internal/rules/labelling-settings",
    );
    expect(editAddress({ itemType: "other", itemKey: "x" })).toBeUndefined();
  });

  it("reads rows and keeps only the two listed reasons", () => {
    expect(overdueRowsOf({ rows: [overdue("check", "chk_a"), { itemType: 1 }] })).toHaveLength(1);
    expect(overdueRowsOf({ rows: [overdue("check", "chk_a", "weird")] })[0]!.reason).toBe(
      "review-date-passed",
    );
    expect(overdueRowsOf(null)).toEqual([]);
  });

  it("lists items with their reason in words", async () => {
    const fake = fakeClient({
      "GET /rules/overdue": () =>
        ready({
          rows: [
            overdue("check", "chk_los-01"),
            overdue("reference-item", "gst-rate/k1", "owner-inactive"),
            overdue("other", "zz"),
          ],
        }),
    });
    render(<OverduePage client={fake.client} />);
    expect(await screen.findByRole("link", { name: "chk_los-01" })).toHaveAttribute(
      "href",
      "/internal/rules/checks/chk_los-01",
    );
    expect(screen.getByText("Owner inactive")).toBeInTheDocument();
    expect(screen.getByText("zz")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "zz" })).toBeNull();
  });
});

describe("RuleToolsPage", () => {
  it("words the sync's counts, or Nothing differs", () => {
    expect(syncLine({ added: 1, retired: 0, revived: 2, ruleLibraryVersion: "v9" })).toBe(
      "Added 1, retired 0, revived 2. Library version v9 is now in force.",
    );
    expect(syncLine({ added: 0, retired: 0, revived: 0 })).toBe(
      "Nothing differs. The library is unchanged.",
    );
    expect(syncLine(undefined)).toBe("Nothing differs. The library is unchanged.");
  });

  it("names the download from the answer, safely", () => {
    expect(attachmentName('attachment; filename="rule-snapshot.json"')).toBe("rule-snapshot.json");
    expect(attachmentName('attachment; filename="../../x"')).toBe("rule-snapshot.json");
    expect(attachmentName(null)).toBe("rule-snapshot.json");
  });

  it("runs the sync after a step-up and shows the counts", async () => {
    const navigate = jest.fn();
    const fake = fakeClient({
      [SYNC_ACTION]: (_o, n) =>
        n === 1
          ? refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" })
          : ready({ added: 2, retired: 1, revived: 0, ruleLibraryVersion: "v3" }),
    });
    const { unmount } = render(<RuleToolsPage client={fake.client} navigate={navigate} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the declaration sync" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm it's you" }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(TOOLS_PATH));
    unmount();
    forgetTaken();
    render(<RuleToolsPage client={fake.client} navigate={navigate} />);
    expect(screen.getAllByTestId("action-notice")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Run the declaration sync" }));
    expect(await screen.findByTestId("action-done")).toHaveTextContent(
      "Added 2, retired 1, revived 0.",
    );
    expect(fake.callsOf(SYNC_ACTION)[1]!.body).toBeUndefined();
  });

  it("downloads the snapshot as an attachment and keeps nothing", async () => {
    const download = jest.fn();
    const headers = new Headers({
      "Content-Disposition": 'attachment; filename="rule-snapshot.json"',
    });
    const fake = fakeClient({
      [SNAPSHOT_ACTION]: () => ready({ version: "v3", checks: [] }, 200, headers),
    });
    render(<RuleToolsPage client={fake.client} download={download} />);
    fireEvent.click(screen.getByRole("button", { name: "Download the rule snapshot" }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const [text, name, type] = download.mock.calls[0]!;
    expect(JSON.parse(text as string)).toEqual({ version: "v3", checks: [] });
    expect(name).toBe("rule-snapshot.json");
    expect(type).toBe("application/json");
    expect(window.sessionStorage.length).toBe(0);
  });

  it("shows the session-ended line", async () => {
    const fake = fakeClient({
      [SYNC_ACTION]: () => refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<RuleToolsPage client={fake.client} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the declaration sync" }));
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});
