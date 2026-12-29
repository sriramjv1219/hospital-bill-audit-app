// A system message (frontend-components section 3): an inline `role="alert"` block for errors and
// an inline `role="status"` block for information. Red only for errors (BR10.7), with the text
// always present, and an optional action button.
import { Button } from "@/components/ui/button";

/** The props of a system message. */
export interface AlertBoxProps {
  readonly tone: "error" | "info";
  readonly text: string;
  readonly action?: {
    readonly label: string;
    readonly onClick: () => void;
    readonly testId?: string;
  };
  readonly testId?: string;
}

/** An error or information block. */
export function AlertBox({ tone, text, action, testId }: AlertBoxProps) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={
        tone === "error"
          ? "alert-error mt-4"
          : "mt-4 rounded-lg border border-border-input bg-background px-4 py-3"
      }
      data-testid={testId}
    >
      <p>{text}</p>
      {action ? (
        <Button
          variant="secondary"
          className="mt-2"
          onClick={action.onClick}
          data-testid={action.testId}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
