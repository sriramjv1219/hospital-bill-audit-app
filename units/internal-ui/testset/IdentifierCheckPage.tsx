"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  tabClient,
  type ApiClient,
  type CallFailure,
  type CallResult,
} from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { billPath, toBillRow, type BillRow } from "@/units/internal-ui/testset/bills";
import { PageViewer } from "@/units/internal-ui/uploads/PagePicture";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/test-set/bills/{testBillId}/identifier-check` (internal-ui W12; BR4.4; test-set-quality
 * BR2.3; code-generation Step 34). The redacted pages one by one with the question, and two answers:
 * "No visible identifier", or "Identifier found", which asks to confirm because the pages are then
 * deleted. The person who uploaded the redaction is refused with SAME_PERSON. A bill with no pages
 * has nothing to check (D4 item 2). The bill's facts come from `GET test-bills/{id}`, which this page
 * reads for its page list (a read the screen inventory does not name; listed for the founder).
 */
type Outcome = "no-identifier" | "identifier-found";

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "done"; readonly state: string }
  | { readonly kind: "refused"; readonly error: CallFailure }
  | { readonly kind: "ended" };

function CheckView({
  row,
  pagePath,
  client,
}: {
  readonly row: BillRow;
  readonly pagePath: string;
  readonly client: ApiClient;
}) {
  const [shown, setShown] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  if (state.kind === "ended") return <SessionEnded pagePath={pagePath} />;
  if (row.state !== "awaiting-check") {
    return <p data-testid="check-not-awaiting">{t("internal.check-id.not-awaiting")}</p>;
  }
  if (row.pages.length === 0) {
    return <p data-testid="check-no-pages">{t("internal.check-id.no-pages")}</p>;
  }
  if (state.kind === "done") {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" data-testid="check-done">
          {state.state === "deleted"
            ? t("internal.check-id.deleted")
            : t("internal.check-id.in-set")}
        </p>
        <p>
          <InternalLink href={billPath(row.testBillId)} prefetch={false}>
            {t("internal.check-id.back")}
          </InternalLink>
        </p>
      </div>
    );
  }
  const sending = state.kind === "sending";
  const send = async (outcome: Outcome) => {
    if (sending) return;
    setState({ kind: "sending" });
    const answer: CallResult = await client.call("POST /test-bills/{testBillId}/identifier-check", {
      params: { testBillId: row.testBillId },
      body: { outcome },
    });
    if (answer.ok) {
      const next = (answer.data as { state?: unknown } | undefined)?.state;
      setState({ kind: "done", state: typeof next === "string" ? next : "in-set" });
    } else if (answer.kind === "session-ended") setState({ kind: "ended" });
    else setState({ kind: "refused", error: answer });
  };
  const refused = state.kind === "refused" ? state.error : undefined;
  return (
    <div className="flex flex-col gap-4" aria-busy={sending}>
      <p>{t("internal.check-id.question")}</p>
      <p className="text-sm text-muted-foreground">{t("internal.check-id.identifiers")}</p>
      <PageViewer
        source="test-bill"
        testBillId={row.testBillId}
        pages={row.pages}
        shown={shown}
        onShow={setShown}
      />
      <ErrorSummary error={refused} />
      {refused?.code === "SAME_PERSON" ? (
        <p data-testid="check-same-person">{t("internal.check-id.same-person")}</p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button disabled={sending} onClick={() => void send("no-identifier")}>
          {sending ? t("internal.sending") : t("internal.check-id.none")}
        </Button>
        <Button variant="destructive" disabled={sending} onClick={() => setConfirming(true)}>
          {t("internal.check-id.found")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("internal.check-id.confirm-title")}
        description={t("internal.check-id.confirm-body")}
        confirmLabel={t("internal.check-id.confirm")}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void send("identifier-found");
        }}
      />
    </div>
  );
}

export function IdentifierCheckPage({
  testBillId,
  pagePath,
  client = tabClient(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>(
    "GET /test-bills/{testBillId}",
    { params: { testBillId } },
    client,
  );
  return (
    <section className="flex flex-col gap-4" data-testid="identifier-check-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.check-id.heading", { id: testBillId })}
      </h1>
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const row = toBillRow(answer);
          if (!row) return <p data-testid="bill-unreadable">{t("internal.bill.unreadable")}</p>;
          return <CheckView row={row} pagePath={pagePath} client={client} />;
        }}
      </LoadState>
    </section>
  );
}
