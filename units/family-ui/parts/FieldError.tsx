// A field's error text (BR10.3): a paragraph with an ID that its field names through
// `aria-describedby`. Nothing is drawn without text.
export function FieldError({ id, text }: { readonly id: string; readonly text?: string }) {
  if (!text) return null;
  return (
    <p id={id} className="mt-1 text-sm font-medium text-destructive">
      {text}
    </p>
  );
}
