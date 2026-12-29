"use client";
// The family footer (frontend-components section 2; FR13.1; WCAG 3.2.6): the disclaimer on every
// screen, and "What this check is not" and "Privacy", which open the same texts as M1 in a dialog
// without leaving the screen, always in the same place.
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { t, type TextKey } from "@/text/catalogue";

const NOT_KEYS: readonly TextKey[] = [
  "family.start.not.advice",
  "family.start.not.outcome",
  "family.start.not.insurance",
  "family.start.not.you-decide",
];

const PRIVACY_KEYS: readonly TextKey[] = [
  "family.start.privacy.what",
  "family.start.privacy.why",
  "family.start.privacy.how-long",
  "family.start.privacy.who",
  "family.start.privacy.rights",
];

/** One footer link and its dialog; Radix returns focus to the link when the dialog closes. */
function FooterDialog({
  name,
  label,
  title,
  keys,
}: {
  readonly name: "not" | "privacy";
  readonly label: string;
  readonly title: string;
  readonly keys: readonly TextKey[];
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="link" data-testid={`shell-footer-${name}`}>
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} data-testid={`shell-dialog-${name}`}>
        <DialogTitle>{title}</DialogTitle>
        <ul className="mt-4 list-disc space-y-2 pl-5">
          {keys.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
        <DialogClose asChild>
          <Button variant="secondary" className="mt-6" data-testid="shell-dialog-close">
            {t("family.shell.dialog-close")}
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

/** The footer with its two dialogs. */
export function FamilyFooter() {
  return (
    <footer className="mt-12 border-t border-border-input/30 bg-background">
      <div className="mx-auto max-w-[1200px] px-4 py-6 text-sm lg:px-8">
        <p data-testid="shell-footer-disclaimer">{t("family.shell.footer-disclaimer")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <FooterDialog
            name="not"
            label={t("family.shell.footer-not")}
            title={t("family.start.not-heading")}
            keys={NOT_KEYS}
          />
          <FooterDialog
            name="privacy"
            label={t("family.shell.footer-privacy")}
            title={t("family.start.privacy-heading")}
            keys={PRIVACY_KEYS}
          />
        </div>
      </div>
    </footer>
  );
}
