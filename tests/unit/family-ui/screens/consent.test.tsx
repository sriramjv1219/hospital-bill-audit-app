/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 22 (W2, W3; US1.4 to US1.7; BR1.3, BR1.6, BR1.9, BR9.2; S2, S3):
// M2, the declined view and the beta step against a fake family API. Synthetic values only.
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT, TEXT_VERSIONS } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { ConsentScreen } from "@/units/family-ui/screens/consent/ConsentScreen";
import {
  EMPTY_FORM,
  adultLabel,
  asksAge,
  betaBody,
  consentBody,
  declarationBody,
  firstProblem,
  formProblems,
} from "@/units/family-ui/screens/consent/consentForm";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/consent",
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

const SEEN = [{ type: "notice-seen" } as const];
const CHECKLIST = {
  status: 200,
  body: { present: [], missing: [], optional: [], pagePrompts: [] },
};

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
  fake.on("POST /api/consent", { status: 204 }).on("POST /api/declaration", { status: 204 });
});
afterEach(() => fake.restore());

function fillMine() {
  fireEvent.click(screen.getByTestId("consent-whose-self"));
  fireEvent.click(screen.getByTestId("consent-authorised"));
  fireEvent.click(screen.getByTestId("consent-agree"));
}

describe("the consent form's checks and bodies", () => {
  it("needs whose bill and the authorisation, and the age path for anyone else", () => {
    expect(formProblems(EMPTY_FORM)).toEqual({
      relationship: "family.consent.need-whose-bill",
      authorised: "family.common.required-tick",
    });
    const parent = { ...EMPTY_FORM, relationship: "parent" as const, authorised: true };
    expect(asksAge(parent)).toBe(true);
    expect(formProblems(parent)).toEqual({ minor: "family.consent.need-under-18" });
    expect(formProblems({ ...parent, minor: "yes" })).toEqual({ guardian: "start.need-guardian" });
    expect(formProblems({ ...parent, minor: "no" })).toEqual({
      adult: "start.need-adult-declaration",
    });
    expect(firstProblem(formProblems(EMPTY_FORM))).toBe("relationship");
    expect(firstProblem({})).toBeUndefined();
  });

  it("sends the notice and consent wording versions and only the fields of the chosen path", () => {
    expect(consentBody(true)).toEqual({
      noticeShown: true,
      processingConsent: true,
      noticeVersion: TEXT_VERSIONS.notice,
      consentWordingVersion: TEXT_VERSIONS.consentWording,
    });
    const base = { ...EMPTY_FORM, authorised: true };
    expect(declarationBody({ ...base, relationship: "self" })).toEqual({
      relationship: "self",
      authorisedToShare: true,
    });
    expect(
      declarationBody({ ...base, relationship: "child", minor: "yes", guardian: true }),
    ).toEqual({
      relationship: "child",
      authorisedToShare: true,
      patientIsMinor: true,
      guardianDeclared: true,
    });
    expect(
      declarationBody({
        ...base,
        relationship: "spouse",
        minor: "no",
        adult: "patient-agrees",
        guardian: true,
      }),
    ).toEqual({
      relationship: "spouse",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-agrees",
    });
    expect(betaBody(false)).toEqual({ agree: false, betaTextVersion: TEXT_VERSIONS.beta });
    expect(adultLabel("patient-has-passed-away", "parent")).toBe("start.adult.passed-away.parent");
    expect(adultLabel("patient-agrees", "parent")).toBe("start.adult.patient-agrees");
  });
});

describe("M2 consent", () => {
  it("sends consent then the declaration, clears the answers and goes to /upload (happy path)", async () => {
    fake.on("GET /api/checklist", CHECKLIST);
    let journey: JourneyContextValue | undefined;
    renderScreen(<ConsentScreen />, { actions: SEEN, onJourney: (j) => (journey = j) });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/upload"));
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/consent",
      "POST /api/declaration",
      "GET /api/checklist",
    ]);
    expect(fake.sent("POST", "/api/declaration")[0]!.body).toEqual({
      relationship: "self",
      authorisedToShare: true,
    });
    expect(journey!.state.consentAnswered).toBe(true);
    expect(screen.getByTestId("consent-whose-self")).not.toBeChecked();
    expect(screen.getByTestId("consent-authorised")).not.toBeChecked();
  });

  it("is reached only from M1 in this tab (BR1.9)", async () => {
    renderScreen(<ConsentScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/"));
    expect(screen.queryByTestId("consent-form")).not.toBeInTheDocument();
  });

  it("never disables Continue: shows each missing item and focuses the first (BR10.3)", async () => {
    renderScreen(<ConsentScreen />, { actions: SEEN });
    const go = await screen.findByTestId("consent-continue");
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(
      await screen.findByText(TEXT["family.consent.need-whose-bill"], {
        selector: "p:not([role])",
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("consent-announce")).toHaveTextContent(
      TEXT["family.consent.need-whose-bill"],
    );
    expect(document.activeElement).toBe(screen.getByTestId("consent-whose-self"));
    expect(fake.requests).toHaveLength(0);
  });

  it("walks the minor path with the guardian declaration", async () => {
    fake.on("GET /api/checklist", CHECKLIST);
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fireEvent.click(await screen.findByTestId("consent-whose-child"));
    fireEvent.click(screen.getByTestId("consent-minor-yes"));
    fireEvent.click(screen.getByTestId("consent-authorised"));
    fireEvent.click(screen.getByTestId("consent-agree"));
    fireEvent.click(screen.getByTestId("consent-continue"));
    expect(
      await screen.findByText(TEXT["start.need-guardian"], { selector: "p:not([role])" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("consent-guardian"));
    fireEvent.click(screen.getByTestId("consent-continue"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/upload"));
    expect(fake.sent("POST", "/api/declaration")[0]!.body).toMatchObject({
      patientIsMinor: true,
      guardianDeclared: true,
    });
  });

  it("walks the adult path and shows the condolence line for 'has passed away'", async () => {
    fake.on("GET /api/checklist", CHECKLIST);
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fireEvent.click(await screen.findByTestId("consent-whose-parent"));
    fireEvent.click(screen.getByTestId("consent-minor-no"));
    fireEvent.click(screen.getByTestId("consent-adult-patient-has-passed-away"));
    expect(screen.getByTestId("consent-sorry")).toHaveTextContent(TEXT["family.consent.sorry"]);
    fireEvent.click(screen.getByTestId("consent-authorised"));
    fireEvent.click(screen.getByTestId("consent-agree"));
    fireEvent.click(screen.getByTestId("consent-continue"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/upload"));
    expect(fake.sent("POST", "/api/declaration")[0]!.body).toMatchObject({
      patientIsMinor: false,
      adultDeclaration: "patient-has-passed-away",
    });
  });

  it("records a decline and shows the declined view with 'Go back' and 'Leave' (S3)", async () => {
    fake.on("DELETE /api/session", { status: 200, body: { deleted: true } });
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fireEvent.click(await screen.findByTestId("consent-whose-self"));
    fireEvent.click(screen.getByTestId("consent-authorised"));
    fireEvent.click(screen.getByTestId("consent-continue"));
    expect(await screen.findByTestId("consent-declined")).toBeInTheDocument();
    expect(fake.sent("POST", "/api/consent")[0]!.body).toMatchObject({ processingConsent: false });
    expect(fake.sent("POST", "/api/declaration")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("consent-go-back"));
    expect(await screen.findByTestId("consent-form")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("consent-continue"));
    fireEvent.click(await screen.findByTestId("consent-leave"));
    expect(await screen.findByTestId("consent-left")).toBeInTheDocument();
    expect(fake.sent("DELETE", "/api/session")).toHaveLength(1);
  });

  it("shows the lock message and a link to /upload after the lock (ANSWERS_LOCKED)", async () => {
    fake.on("POST /api/consent", failWith(409, "ANSWERS_LOCKED"));
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    expect(await screen.findByTestId("consent-locked")).toHaveTextContent(
      TEXT["error.answers-locked"],
    );
    expect(screen.getByTestId("consent-locked-link")).toHaveAttribute("href", "/upload");
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("shows the error text of a failed call and keeps the answers", async () => {
    fake.on("POST /api/declaration", failWith(500, "INTERNAL"));
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    expect(await screen.findByTestId("consent-error")).toBeInTheDocument();
    expect(screen.getByTestId("consent-whose-self")).toBeChecked();
  });

  it("asks the beta question when a gate is still closed, and records the answer", async () => {
    fake
      .on("GET /api/checklist", failWith(403, "GATE_NOT_PASSED"))
      .on("POST /api/beta-consent", { status: 204 });
    let journey: JourneyContextValue | undefined;
    renderScreen(<ConsentScreen />, { actions: SEEN, onJourney: (j) => (journey = j) });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    expect(await screen.findByTestId("consent-beta")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("consent-beta-agree"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/upload"));
    expect(fake.sent("POST", "/api/beta-consent")[0]!.body).toEqual({
      agree: true,
      betaTextVersion: TEXT_VERSIONS.beta,
    });
    expect(journey!.state.betaAgreed).toBe(true);
  });

  it("returns to the form with a message when the beta answer is refused, and shows other failures", async () => {
    fake
      .on("GET /api/checklist", failWith(403, "GATE_NOT_PASSED"))
      .on("POST /api/beta-consent", [
        failWith(500, "INTERNAL"),
        failWith(422, "VALIDATION_FAILED"),
      ]);
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    fireEvent.click(await screen.findByTestId("consent-beta-decline"));
    expect(await screen.findByTestId("consent-error")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("consent-beta-decline"));
    expect(await screen.findByTestId("consent-form")).toBeInTheDocument();
    expect(screen.getByTestId("consent-error")).toHaveTextContent(
      TEXT["family.common.something-wrong"],
    );
  });

  it("shows the error when the checklist read fails for another reason", async () => {
    fake.on("GET /api/checklist", failWith(500, "INTERNAL"));
    renderScreen(<ConsentScreen />, { actions: SEEN });
    fillMine();
    fireEvent.click(await screen.findByTestId("consent-continue"));
    expect(await screen.findByTestId("consent-error")).toBeInTheDocument();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});
