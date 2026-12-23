"use client";

import { useId, useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { Input } from "@/components/ui/input";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import {
  accountRowsOf,
  addAccountBody,
  checkAddAccount,
  EMPTY_ACCOUNT,
  ROLE_TEXT,
  rolesText,
  STAFF_ROLES,
  toggleRole,
  type AccountProblems,
  type AccountRow,
  type AddAccountForm,
} from "@/units/internal-ui/admin/accounts";
import { nextOf } from "@/units/internal-ui/library/items";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/admin/accounts` (internal-ui W20; frontend-components AccountsPage; rules-access BR9.4
 * to BR9.7; BR1.5; code-generation Step 44), ops only.
 * - The accounts table: display name, roles, active, added. Never the subject or the issuer.
 * - "Add an account" (display name, issuer, subject, roles) and, for a chosen account, "Set roles",
 *   "Deactivate", "Activate" and "Anonymise". Each needs a step-up with an empty allowlist, so after
 *   the step-up every field is typed or chosen again (BR2.2).
 * - Anonymise asks for confirmation first, saying the name becomes `former-<staffId>`.
 * - A refusal that would leave no active ops account says "At least one active ops account must
 *   remain." (the API answers VALIDATION_FAILED for it).
 */
export const ACCOUNTS_PATH = "/internal/admin/accounts";
export const ADD_ACTION = "POST /accounts";
export const ROLES_ACTION = "PUT /accounts/roles";
export const DEACTIVATE_ACTION = "POST /accounts/deactivate";
export const ACTIVATE_ACTION = "POST /accounts/activate";
export const ANONYMISE_ACTION = "POST /accounts/anonymise";

/** The page's words for an account change the API refused as VALIDATION_FAILED. */
export function changeRefusalText(action: string) {
  return (error: CallFailure): string | undefined => {
    if (error.code !== "VALIDATION_FAILED" || (error.problems?.length ?? 0) > 0) return undefined;
    if (action === ROLES_ACTION || action === DEACTIVATE_ACTION) {
      return t("internal.accounts.last-ops");
    }
    if (action === ACTIVATE_ACTION) return t("internal.accounts.anonymised-stays");
    if (action === ANONYMISE_ACTION) return t("internal.accounts.anonymise-needs");
    return undefined;
  };
}

function RoleChoices({
  legend,
  roles,
  onChange,
  problem,
  testId,
}: {
  readonly legend: string;
  readonly roles: readonly StaffRole[];
  readonly onChange: (roles: StaffRole[]) => void;
  readonly problem?: string;
  readonly testId: string;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-1" data-testid={testId}>
      <legend className="font-medium">{legend}</legend>
      {STAFF_ROLES.map((role) => (
        <label key={role} className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            className="size-5"
            checked={roles.includes(role)}
            onChange={() => onChange(toggleRole(roles, role))}
            {...(problem ? { "aria-describedby": `${id}-problem` } : {})}
          />
          {t(ROLE_TEXT[role])}
        </label>
      ))}
      {problem ? (
        <p id={`${id}-problem`} className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </fieldset>
  );
}

function TextField({
  label,
  value,
  onChange,
  problem,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly problem?: string;
  readonly testId: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        autoComplete="off"
        data-testid={testId}
        onChange={(e) => onChange(e.target.value)}
        {...(problem ? { "aria-invalid": true, "aria-describedby": `${id}-problem` } : {})}
      />
      {problem ? (
        <p id={`${id}-problem`} className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function AddAccount({
  client,
  navigate,
  onChanged,
  onSessionEnded,
}: {
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly onChanged: () => void;
  readonly onSessionEnded: () => void;
}) {
  const stepUp = useStepUp(ACCOUNTS_PATH, ADD_ACTION, navigate);
  const [form, setForm] = useState<AddAccountForm>(EMPTY_ACCOUNT);
  const [problems, setProblems] = useState<AccountProblems>({});
  const set = (patch: Partial<AddAccountForm>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
      data-testid="account-add"
    >
      <h2 className="text-lg font-semibold">{t("internal.accounts.add")}</h2>
      <ActionPanel
        testId="account-add-panel"
        label={t("internal.accounts.add")}
        {...(stepUp.kept ? { notice: t("internal.accounts.type-again") } : {})}
        beforeSend={() => {
          const found = checkAddAccount(form);
          setProblems(found);
          return Object.keys(found).length === 0;
        }}
        run={() => client.call(ADD_ACTION, { body: addAccountBody(form) })}
        doneText={t("internal.accounts.added")}
        onDone={() => {
          setForm(EMPTY_ACCOUNT);
          onChanged();
        }}
        onStepUp={() => stepUp.go({})}
        onSessionEnded={onSessionEnded}
      >
        <TextField
          label={t("internal.accounts.name")}
          value={form.displayName}
          onChange={(displayName) => set({ displayName })}
          testId="account-name"
          {...(problems.displayName ? { problem: problems.displayName } : {})}
        />
        <TextField
          label={t("internal.accounts.issuer")}
          value={form.issuer}
          onChange={(issuer) => set({ issuer })}
          testId="account-issuer"
          {...(problems.issuer ? { problem: problems.issuer } : {})}
        />
        <TextField
          label={t("internal.accounts.subject")}
          value={form.subject}
          onChange={(subject) => set({ subject })}
          testId="account-subject"
          {...(problems.subject ? { problem: problems.subject } : {})}
        />
        <RoleChoices
          legend={t("internal.accounts.roles")}
          roles={form.roles}
          onChange={(roles) => set({ roles })}
          testId="account-add-roles"
          {...(problems.roles ? { problem: problems.roles } : {})}
        />
      </ActionPanel>
    </section>
  );
}

function ChangeAccount({
  accounts,
  client,
  navigate,
  onChanged,
  onSessionEnded,
}: {
  readonly accounts: readonly AccountRow[];
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly onChanged: () => void;
  readonly onSessionEnded: () => void;
}) {
  const pickId = useId();
  const roleStep = useStepUp(ACCOUNTS_PATH, ROLES_ACTION, navigate);
  const offStep = useStepUp(ACCOUNTS_PATH, DEACTIVATE_ACTION, navigate);
  const onStep = useStepUp(ACCOUNTS_PATH, ACTIVATE_ACTION, navigate);
  const anonStep = useStepUp(ACCOUNTS_PATH, ANONYMISE_ACTION, navigate);
  const [accountId, setAccountId] = useState("");
  const [roles, setRoles] = useState<StaffRole[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const chosen = accounts.find((a) => a.accountId === accountId);
  const noneChosen = chosen ? undefined : t("internal.accounts.choose-first");
  const stepNotice = (kept: unknown) =>
    kept ? { notice: t("internal.accounts.choose-again") } : {};
  const body = { accountId };
  return (
    <section
      className="flex flex-col gap-4 rounded-lg border border-border-input/40 p-4"
      data-testid="account-change"
    >
      <h2 className="text-lg font-semibold">{t("internal.accounts.change")}</h2>
      <div className="flex flex-col gap-1">
        <label htmlFor={pickId} className="font-medium">
          {t("internal.accounts.account")}
        </label>
        <select
          id={pickId}
          className="min-h-11 max-w-full rounded-md border border-border-input bg-background px-3"
          value={accountId}
          data-testid="account-pick"
          onChange={(e) => {
            const next = accounts.find((a) => a.accountId === e.target.value);
            setAccountId(e.target.value);
            setRoles(next ? [...next.roles] : []);
            setConfirmed(false);
          }}
        >
          <option value="">{t("internal.accounts.choose")}</option>
          {accounts.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {a.displayName}
            </option>
          ))}
        </select>
        {chosen ? (
          <p className="text-sm" data-testid="account-chosen">
            {tf("internal.accounts.chosen", {
              roles: rolesText(chosen.roles),
              active: chosen.active
                ? t("internal.accounts.active")
                : t("internal.accounts.inactive"),
            })}
          </p>
        ) : null}
      </div>
      <ActionPanel
        testId="account-roles-panel"
        label={t("internal.accounts.set-roles")}
        {...stepNotice(roleStep.kept)}
        disabled={!chosen || roles.length === 0}
        {...(noneChosen
          ? { disabledReason: noneChosen }
          : roles.length === 0
            ? { disabledReason: t("internal.accounts.need-role") }
            : {})}
        run={() =>
          client.call(ROLES_ACTION, {
            body: { accountId, roles: STAFF_ROLES.filter((r) => roles.includes(r)) },
          })
        }
        refusalText={changeRefusalText(ROLES_ACTION)}
        doneText={t("internal.accounts.roles-set")}
        onDone={onChanged}
        onStepUp={() => roleStep.go({})}
        onSessionEnded={onSessionEnded}
      >
        <RoleChoices
          legend={t("internal.accounts.new-roles")}
          roles={roles}
          onChange={setRoles}
          testId="account-change-roles"
        />
      </ActionPanel>
      <ActionPanel
        testId="account-deactivate-panel"
        label={t("internal.accounts.deactivate")}
        variant="destructive"
        {...stepNotice(offStep.kept)}
        disabled={!chosen || !chosen.active}
        {...(noneChosen
          ? { disabledReason: noneChosen }
          : chosen && !chosen.active
            ? { disabledReason: t("internal.accounts.already-inactive") }
            : {})}
        run={() => client.call(DEACTIVATE_ACTION, { body })}
        refusalText={changeRefusalText(DEACTIVATE_ACTION)}
        doneText={t("internal.accounts.deactivated")}
        onDone={onChanged}
        onStepUp={() => offStep.go({})}
        onSessionEnded={onSessionEnded}
      />
      <ActionPanel
        testId="account-activate-panel"
        label={t("internal.accounts.activate")}
        variant="secondary"
        {...stepNotice(onStep.kept)}
        disabled={!chosen || chosen.active || chosen.anonymised}
        {...(noneChosen
          ? { disabledReason: noneChosen }
          : chosen?.anonymised
            ? { disabledReason: t("internal.accounts.anonymised-stays") }
            : chosen?.active
              ? { disabledReason: t("internal.accounts.already-active") }
              : {})}
        run={() => client.call(ACTIVATE_ACTION, { body })}
        refusalText={changeRefusalText(ACTIVATE_ACTION)}
        doneText={t("internal.accounts.activated")}
        onDone={onChanged}
        onStepUp={() => onStep.go({})}
        onSessionEnded={onSessionEnded}
      />
      <ActionPanel
        testId="account-anonymise-panel"
        label={t("internal.accounts.anonymise")}
        variant="destructive"
        {...(anonStep.kept
          ? stepNotice(anonStep.kept)
          : confirmed
            ? { notice: t("internal.redact.confirmed") }
            : {})}
        disabled={!chosen || chosen.active || chosen.anonymised}
        {...(noneChosen
          ? { disabledReason: noneChosen }
          : chosen?.active
            ? { disabledReason: t("internal.accounts.deactivate-first") }
            : chosen?.anonymised
              ? { disabledReason: t("internal.accounts.already-anonymised") }
              : {})}
        beforeSend={() => {
          if (confirmed) return true;
          setConfirming(true);
          return false;
        }}
        run={() => client.call(ANONYMISE_ACTION, { body })}
        refusalText={changeRefusalText(ANONYMISE_ACTION)}
        doneText={t("internal.accounts.anonymised")}
        onDone={() => {
          setConfirmed(false);
          onChanged();
        }}
        onStepUp={() => anonStep.go({})}
        onSessionEnded={onSessionEnded}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("internal.accounts.anonymise-title")}
        description={tf("internal.accounts.anonymise-body", { id: accountId || "—" })}
        confirmLabel={t("internal.accounts.anonymise-confirm")}
        destructive
        onConfirm={() => {
          setConfirming(false);
          setConfirmed(true);
        }}
      />
    </section>
  );
}

export function AccountsPage({
  client = tabClient(),
  navigate,
}: {
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const paged = usePagedRows<AccountRow>("GET /accounts", {}, accountRowsOf, nextOf, client);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={ACCOUNTS_PATH} />;
  const onSessionEnded = () => setEnded(true);
  return (
    <section className="flex flex-col gap-6" data-testid="accounts-page">
      <h1 className="text-2xl font-semibold">{t("internal.accounts.heading")}</h1>
      <LoadState data={paged.first} pagePath={ACCOUNTS_PATH}>
        {() => (
          <>
            <DataTable<AccountRow>
              caption={t("internal.accounts.caption")}
              rows={paged.rows}
              rowKey={(r) => r.accountId}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                { header: t("internal.accounts.name"), cell: (r) => r.displayName },
                { header: t("internal.accounts.roles"), cell: (r) => rolesText(r.roles) },
                {
                  header: t("internal.accounts.state"),
                  cell: (r) =>
                    r.anonymised
                      ? t("internal.accounts.anonymised-word")
                      : r.active
                        ? t("internal.accounts.active")
                        : t("internal.accounts.inactive"),
                },
                {
                  header: t("internal.accounts.added-at"),
                  cell: (r) => <DateTime value={r.createdAt} />,
                },
              ]}
            />
            <ChangeAccount
              accounts={paged.rows}
              client={client}
              {...(navigate ? { navigate } : {})}
              onChanged={paged.first.reload}
              onSessionEnded={onSessionEnded}
            />
          </>
        )}
      </LoadState>
      <AddAccount
        client={client}
        {...(navigate ? { navigate } : {})}
        onChanged={paged.first.reload}
        onSessionEnded={onSessionEnded}
      />
    </section>
  );
}
