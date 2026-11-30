// A list of messages announced to assistive technology, shown in the system-error style.
export function ErrorList({ messages, testId }: { messages: readonly string[]; testId: string }) {
  if (messages.length === 0) return null;
  return (
    <div role="alert" className="alert-error" data-testid={testId}>
      <ul className="list-disc pl-5">
        {messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </div>
  );
}
