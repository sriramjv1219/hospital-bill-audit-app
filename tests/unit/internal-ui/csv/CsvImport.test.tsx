/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 22 (W6 steps 3 to 6; S5, S6, S18): the CSV import component and
// the download helper. Synthetic data only: every key and value is invented.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CsvImport } from "@/units/internal-ui/csv/CsvImport";
import { downloadText } from "@/units/internal-ui/csv/download";
import { MAX_CSV_BYTES, toCsv } from "@/units/internal-ui/csv/readCsv";
import { templateFor } from "@/units/internal-ui/csv/template";
import { TextEncoder } from "node:util";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

// jsdom has no TextEncoder; the browsers the tools support do.
Object.assign(globalThis, { TextEncoder });

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const HEADER = templateFor("gst-rate");
const good = (key: string) => [
  key,
  "add",
  "",
  "",
  "0.18",
  "Synthetic GST note",
  "01/04/2026",
  OPS_ID,
  "01/04/2027",
];

function fileOf(text: string, size?: number): File {
  const file = new File([text], "synthetic.csv", { type: "text/csv" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  if (typeof (file as { text?: unknown }).text !== "function") {
    Object.defineProperty(file, "text", { value: async () => text, configurable: true });
  }
  return file;
}

function pick(file: File) {
  fireEvent.change(screen.getByTestId("csv-file"), { target: { files: [file] } });
}

const CHANGE = "chg_AAAAAAAAAAAAAAAAAAAAAA";

describe("CsvImport", () => {
  it("refuses a file over 4 MB before reading it", async () => {
    const { client, calls } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf("ignored", MAX_CSV_BYTES + 1));
    expect(await screen.findByTestId("csv-refused")).toHaveTextContent("over 4 MB");
    expect(calls).toHaveLength(0);
  });

  it("S5: refuses 2,001 rows naming the row limit; nothing sent", async () => {
    const { client, calls } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    const rows = [HEADER, ...Array.from({ length: 2001 }, (_, i) => good(`k${i}`))];
    pick(fileOf(toCsv(rows)));
    expect(await screen.findByTestId("csv-refused")).toHaveTextContent("more than 2,000 rows");
    expect(calls).toHaveLength(0);
  });

  it("lists the rows' problems by line and column; nothing sent", async () => {
    const { client, calls } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    const bad = good("k2");
    bad[4] = "eighteen";
    pick(fileOf(toCsv([HEADER, good("k1"), bad])));
    expect(await screen.findByTestId("csv-problems")).toHaveTextContent(
      "Line 3, column rate: Rate must be a number.",
    );
    expect(calls).toHaveLength(0);
  });

  it("refuses a bad header and an unclosed quote", async () => {
    const { client } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf("a,b\n1,2\n"));
    expect(await screen.findByTestId("csv-refused")).toHaveTextContent(
      "does not match the template",
    );
    pick(fileOf(`${HEADER.join(",")}\n"open`));
    await waitFor(() =>
      expect(screen.getByTestId("csv-refused")).toHaveTextContent("Line 2 has a quote"),
    );
  });

  it("sends a ready file with the why and source, then links to the change", async () => {
    const fake = fakeClient({
      "POST /rules/reference-items": () => ready({ changeId: CHANGE }, 202),
    });
    render(
      <CsvImport list="gst-rate" client={fake.client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf(toCsv([HEADER, good("k1"), good("k2")])));
    expect(await screen.findByTestId("csv-ready")).toHaveTextContent("2 rows are ready to send.");
    fireEvent.click(screen.getByRole("button", { name: "Propose these rows" }));
    expect(await screen.findAllByText(/is required/)).toHaveLength(2);
    expect(fake.calls).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(/Why this change is needed/), {
      target: { value: "Synthetic update" },
    });
    fireEvent.change(screen.getByLabelText(/Where this change comes from/), {
      target: { value: "Synthetic list" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose these rows" }));
    await waitFor(() => expect(fake.calls).toHaveLength(1));
    const body = fake.calls[0]!.options.body as { edits: unknown[]; why: string; source: string };
    expect(body.edits).toHaveLength(2);
    expect(body.why).toBe("Synthetic update");
    expect(await screen.findByRole("link", { name: "Open the change" })).toHaveAttribute(
      "href",
      `/internal/rules/changes/${CHANGE}`,
    );
  });

  it("S6: shows the API's problems at line position + 2", async () => {
    const fake = fakeClient({
      "POST /rules/reference-items": () =>
        refused({ problems: [{ position: 36, field: "entry.reviewDate", reason: "missing" }] }),
    });
    render(
      <CsvImport list="gst-rate" client={fake.client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf(toCsv([HEADER, good("k1")])));
    await screen.findByTestId("csv-ready");
    fireEvent.change(screen.getByLabelText(/Why this change is needed/), {
      target: { value: "w" },
    });
    fireEvent.change(screen.getByLabelText(/Where this change comes from/), {
      target: { value: "s" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose these rows" }));
    expect(await screen.findByTestId("csv-problems")).toHaveTextContent(
      "Line 38, column reviewDate: Review date is required.",
    );
  });

  it("shows the session-ended line when the session has ended", async () => {
    const fake = fakeClient({
      "POST /rules/reference-items": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(
      <CsvImport list="gst-rate" client={fake.client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf(toCsv([HEADER, good("k1")])));
    await screen.findByTestId("csv-ready");
    fireEvent.change(screen.getByLabelText(/Why this change is needed/), {
      target: { value: "w" },
    });
    fireEvent.change(screen.getByLabelText(/Where this change comes from/), {
      target: { value: "s" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose these rows" }));
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });

  it("offers the list's template as a download", () => {
    const createObjectURL = jest.fn(() => "blob:synthetic");
    const revokeObjectURL = jest.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const { client } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Download the template for this list" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:synthetic");
    click.mockRestore();
  });

  it("clears the result when the file is removed", async () => {
    const { client } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    pick(fileOf(toCsv([HEADER, good("k1")])));
    await screen.findByTestId("csv-ready");
    fireEvent.change(screen.getByTestId("csv-file"), { target: { files: [] } });
    await waitFor(() => expect(screen.queryByTestId("csv-ready")).toBeNull());
  });
});

describe("CsvImport read failure", () => {
  it("says the file could not be read", async () => {
    const { client } = fakeClient({});
    render(
      <CsvImport list="gst-rate" client={client} pagePath="/internal/rules/reference-items" />,
    );
    const file = fileOf("x");
    Object.defineProperty(file, "text", {
      value: async () => Promise.reject(new Error("gone")),
      configurable: true,
    });
    pick(file);
    expect(await screen.findByTestId("csv-refused")).toHaveTextContent("could not be read");
  });
});

describe("downloadText", () => {
  it("clicks a link to an object URL and revokes it, even when the click throws", () => {
    const revoke = jest.fn();
    expect(() =>
      downloadText("a,b", "x.csv", "text/csv", {
        createUrl: () => "blob:1",
        revokeUrl: revoke,
        click: () => {
          throw new Error("blocked");
        },
      }),
    ).toThrow("blocked");
    expect(revoke).toHaveBeenCalledWith("blob:1");
  });

  it("passes the file name and the blob's type", () => {
    let blob: Blob | undefined;
    const click = jest.fn();
    downloadText("{}", "rule-snapshot.json", "application/json", {
      createUrl: (b) => {
        blob = b;
        return "blob:2";
      },
      revokeUrl: () => undefined,
      click,
    });
    expect(blob?.type).toBe("application/json");
    expect(click).toHaveBeenCalledWith("blob:2", "rule-snapshot.json");
  });
});
