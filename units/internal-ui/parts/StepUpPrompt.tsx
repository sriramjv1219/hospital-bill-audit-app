"use client";

import { Button } from "@/components/ui/button";
import { t } from "@/text/catalogue";

/*
 * The step-up prompt (internal-ui W3 step 2; code-generation Step 17): "This needs a fresh second
 * factor." with "Confirm it's you". Pressing it hands control to the page, which keeps the allowed
 * fields (stepUpStore) and goes to the provider; this part does no navigation itself.
 */
export function StepUpPrompt({ onConfirm }: { readonly onConfirm: () => void }) {
  return (
    <div role="status" data-testid="step-up-prompt" className="flex flex-col gap-2">
      <p>{t("internal.step-up.needed")}</p>
      <div>
        <Button onClick={onConfirm}>{t("internal.step-up.button")}</Button>
      </div>
    </div>
  );
}
