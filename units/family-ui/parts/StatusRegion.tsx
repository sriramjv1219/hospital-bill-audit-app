// The polite live region (frontend-components section 3; BR4.8, BR5.4, BR6.5, BR8.3): always in
// the page, so a change of its text is announced without moving focus.
export function StatusRegion({
  text,
  testId,
  visible = false,
}: {
  readonly text?: string;
  readonly testId?: string;
  readonly visible?: boolean;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={visible ? "mt-2" : "sr-only"}
      data-testid={testId}
    >
      {text ?? ""}
    </div>
  );
}
