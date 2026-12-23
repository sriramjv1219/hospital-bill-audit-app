import type { StaffRole } from "@/contracts/types/interfaces/units";
import { idPattern } from "@/contracts/shared/library/ids";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * The staff accounts page's data (internal-ui W20; rules-access BR9.4 to BR9.7; code-generation
 * Step 44): the rows of `GET accounts`, which never carry the subject or the issuer, and the
 * browser checks of the add-account form. Pure.
 */

/** The three staff roles, in the order the form shows them. */
export const STAFF_ROLES: readonly StaffRole[] = Object.freeze(["ops", "domain-admin", "support"]);

/** A staff account's ID. */
export const STAFF_ID_PATTERN = idPattern("StaffId");

/** One account as the page shows it. */
export interface AccountRow {
  readonly accountId: string;
  readonly displayName: string;
  readonly roles: readonly StaffRole[];
  readonly active: boolean;
  readonly createdAt: string;
  readonly anonymised: boolean;
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The rows of `GET accounts`; a subject or issuer, if ever sent, is not read. */
export function accountRowsOf(answer: unknown): AccountRow[] {
  const rows = record(answer).rows;
  if (!Array.isArray(rows)) return [];
  return rows.map(record).flatMap((r) => {
    if (typeof r.accountId !== "string" || !STAFF_ID_PATTERN.test(r.accountId)) return [];
    return [
      {
        accountId: r.accountId,
        displayName: typeof r.displayName === "string" ? r.displayName : "",
        roles: Array.isArray(r.roles)
          ? r.roles.filter((x): x is StaffRole => STAFF_ROLES.includes(x as StaffRole))
          : [],
        active: r.active === true,
        createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
        anonymised: typeof r.anonymisedAt === "string",
      },
    ];
  });
}

/** The add-account form. */
export interface AddAccountForm {
  readonly displayName: string;
  readonly issuer: string;
  readonly subject: string;
  readonly roles: readonly StaffRole[];
}

export const EMPTY_ACCOUNT: AddAccountForm = Object.freeze({
  displayName: "",
  issuer: "",
  subject: "",
  roles: [],
});

/** Field problems of the add-account form, by field. */
export type AccountProblems = Partial<Record<keyof AddAccountForm, string>>;

/** The form's checks (the API's limits): 1 to 100, 1 to 256, 1 to 256 characters; one role or more. */
export function checkAddAccount(form: AddAccountForm): AccountProblems {
  const problems: AccountProblems = {};
  const name = form.displayName.trim();
  if (name === "") problems.displayName = t("internal.accounts.need-name");
  else if (name.length > 100) problems.displayName = tf("internal.accounts.too-long", { max: 100 });
  const issuer = form.issuer.trim();
  if (issuer === "") problems.issuer = t("internal.accounts.need-issuer");
  else if (issuer.length > 256) problems.issuer = tf("internal.accounts.too-long", { max: 256 });
  const subject = form.subject.trim();
  if (subject === "") problems.subject = t("internal.accounts.need-subject");
  else if (subject.length > 256) problems.subject = tf("internal.accounts.too-long", { max: 256 });
  if (form.roles.length === 0) problems.roles = t("internal.accounts.need-role");
  return problems;
}

/** The body of `POST accounts`. */
export function addAccountBody(form: AddAccountForm) {
  return {
    displayName: form.displayName.trim(),
    issuer: form.issuer.trim(),
    subject: form.subject.trim(),
    roles: STAFF_ROLES.filter((r) => form.roles.includes(r)),
  };
}

/** A role list toggled. */
export function toggleRole(roles: readonly StaffRole[], role: StaffRole): StaffRole[] {
  return roles.includes(role) ? roles.filter((r) => r !== role) : [...roles, role];
}

/** Each role's words. */
export const ROLE_TEXT: Readonly<Record<StaffRole, TextKey>> = Object.freeze({
  ops: "internal.role.ops",
  "domain-admin": "internal.role.domain-admin",
  support: "internal.role.support",
});

/** The roles in words. */
export function rolesText(roles: readonly StaffRole[]): string {
  return roles.map((r) => t(ROLE_TEXT[r])).join(", ");
}
