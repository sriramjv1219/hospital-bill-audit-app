/**
 * @jest-environment jsdom
 */
// Step 28: the skeleton consumers of session-privacy (CN-SP3, CN-SP4, CN-SP5, CN-SP12): the start
// screen's three adult declarations, the version IDs it sends, the lock message, the end
// screen's two deletion messages, and the declaration texts' wording (BR3.6).
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  ADULT_DECLARATIONS,
  adultDeclarationLabel,
  declarationBody,
  declarationProblems,
  RELATIONSHIPS,
  withAdultDeclaration,
  type DeclarationAnswers,
} from "@/app/_skeleton/forms";
import { ReportScreen } from "@/app/_skeleton/screens/ReportScreen";
import { StartScreen } from "@/app/_skeleton/screens/StartScreen";
import { isKnownTextVersion, TEXT, TEXT_VERSIONS } from "@/text/catalogue";
import markupReport from "@/tests/fixtures/synthetic/findings-report/report-content-markup.json";

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

interface Reply {
  status: number;
  body?: unknown;
}

function fakeFetch(routes: Record<string, Reply>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const reply = routes[`${method} ${url}`];
    const status = reply?.status ?? 500;
    const headers = new Map<string, string>();
    if (reply?.body !== undefined) headers.set("content-type", "application/json");
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
      json: async () => reply?.body ?? { code: "INTERNAL" },
    } as unknown as Response;
  }) as never;
  return calls;
}

const ADULT: DeclarationAnswers = {
  relationship: "parent",
  authorisedToShare: true,
  patientIsMinor: false,
  guardianDeclared: false,
  adultDeclaration: [],
};

beforeEach(() => push.mockReset());

describe("the declaration form", () => {
  it("refuses zero adult declarations", () => {
    expect(declarationProblems(ADULT)).toEqual(["start.need-adult-declaration"]);
  });

  it("refuses two adult declarations", () => {
    const two = withAdultDeclaration(
      withAdultDeclaration(ADULT, "patient-agrees", true),
      "patient-cannot-decide",
      true,
    );
    expect(declarationProblems(two)).toEqual(["start.one-adult-declaration"]);
    expect(declarationBody(two).adultDeclaration).toBeUndefined();
  });

  it("sends exactly the one adult declaration ticked", () => {
    for (const value of ADULT_DECLARATIONS) {
      const body = declarationBody(withAdultDeclaration(ADULT, value, true));
      expect(body).toEqual({
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: value,
      });
    }
  });

  it("never asks the age or a declaration on the 'Mine' path", () => {
    const self = { ...ADULT, relationship: "self" as const };
    expect(declarationProblems(self)).toEqual([]);
    expect(declarationBody(withAdultDeclaration(self, "patient-agrees", true))).toEqual({
      relationship: "self",
      authorisedToShare: true,
    });
  });

  it("words every declaration without the banned words, naming the relationship when passed away (BR3.6)", () => {
    const banned = /deceased|death certificate|legal heir|proof/i;
    for (const relationship of RELATIONSHIPS) {
      for (const value of ADULT_DECLARATIONS) {
        const text = TEXT[adultDeclarationLabel(value, relationship)];
        expect(text).not.toMatch(banned);
      }
    }
    expect(TEXT["start.adult.passed-away.parent"]).toMatch(/^My parent has passed away/);
    expect(TEXT["start.guardian-declared"]).not.toMatch(banned);
  });

  it("knows only the current text version IDs", () => {
    expect(isKnownTextVersion("notice", TEXT_VERSIONS.notice)).toBe(true);
    expect(isKnownTextVersion("consentWording", TEXT_VERSIONS.consentWording)).toBe(true);
    expect(isKnownTextVersion("beta", TEXT_VERSIONS.beta)).toBe(true);
    expect(isKnownTextVersion("notice", TEXT_VERSIONS.consentWording)).toBe(false);
    expect(isKnownTextVersion("beta", "beta-1999-01-01")).toBe(false);
  });
});

describe("StartScreen", () => {
  it("shows the three adult tick boxes for a parent, with their test IDs", async () => {
    fakeFetch({ "POST /api/session": { status: 201 } });
    render(<StartScreen />);
    fireEvent.change(screen.getByLabelText(TEXT["start.relationship"]), {
      target: { value: "parent" },
    });
    for (const id of ["start-adult-consent", "start-adult-cannot-decide", "start-deceased"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.queryByTestId("start-guardian")).not.toBeInTheDocument();
  });

  it("refuses two ticked adult declarations before sending anything", async () => {
    const calls = fakeFetch({ "POST /api/session": { status: 201 } });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    fireEvent.click(screen.getByLabelText(TEXT["start.notice-shown"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.processing-consent"]));
    fireEvent.change(screen.getByLabelText(TEXT["start.relationship"]), {
      target: { value: "spouse" },
    });
    fireEvent.click(screen.getByLabelText(TEXT["start.authorised-to-share"]));
    fireEvent.click(screen.getByTestId("start-adult-consent"));
    fireEvent.click(screen.getByTestId("start-deceased"));
    fireEvent.click(screen.getByTestId("start-continue"));
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["start.one-adult-declaration"]);
    expect(calls).toHaveLength(1);
  });

  it("sends the version IDs and the one declaration, then goes to the upload screen", async () => {
    const calls = fakeFetch({
      "POST /api/session": { status: 201 },
      "POST /api/consent": { status: 204 },
      "POST /api/declaration": { status: 204 },
    });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    fireEvent.click(screen.getByLabelText(TEXT["start.notice-shown"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.processing-consent"]));
    fireEvent.change(screen.getByLabelText(TEXT["start.relationship"]), {
      target: { value: "parent" },
    });
    fireEvent.click(screen.getByLabelText(TEXT["start.authorised-to-share"]));
    fireEvent.click(screen.getByTestId("start-adult-cannot-decide"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("start-continue"));
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/upload"));
    expect(calls[1]!.body).toEqual({
      noticeShown: true,
      processingConsent: true,
      noticeVersion: TEXT_VERSIONS.notice,
      consentWordingVersion: TEXT_VERSIONS.consentWording,
    });
    expect(calls[2]!.body).toMatchObject({ adultDeclaration: "patient-cannot-decide" });
  });

  it("shows the lock message when the answers are locked", async () => {
    fakeFetch({
      "POST /api/session": { status: 200 },
      "POST /api/consent": { status: 409, body: { code: "ANSWERS_LOCKED" } },
    });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    fireEvent.click(screen.getByLabelText(TEXT["start.notice-shown"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.processing-consent"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.authorised-to-share"]));
    await act(async () => {
      fireEvent.click(screen.getByTestId("start-continue"));
    });
    expect(await screen.findByTestId("start-errors")).toHaveTextContent(
      TEXT["error.answers-locked"],
    );
    expect(push).not.toHaveBeenCalled();
  });
});

describe("the end screen", () => {
  it.each([
    ["DELETE", "/api/session", "report-discard", true, "report.deleted"],
    ["DELETE", "/api/session", "report-discard", false, "report.deletion-pending"],
    ["POST", "/api/session/finish", "report-finish", true, "report.deleted"],
    ["POST", "/api/session/finish", "report-finish", false, "report.deletion-pending"],
  ] as const)(
    "%s %s with deleted %s shows the right message",
    async (method, url, button, deleted, key) => {
      fakeFetch({
        "GET /api/report": { status: 200, body: markupReport },
        [`${method} ${url}`]: { status: 202, body: { deleted } },
      });
      render(<ReportScreen />);
      await screen.findByTestId("report-content");
      await act(async () => {
        fireEvent.click(screen.getByTestId(button));
      });
      expect(await screen.findByTestId("report-ended-deletion")).toHaveTextContent(TEXT[key]);
    },
  );
});
