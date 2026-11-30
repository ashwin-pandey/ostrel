export function InlineError({ message, onRetry, onDismiss }: { message: string; onRetry?: () => void; /** Adds a Dismiss button: the notice stays until the person closes it. */ onDismiss?: () => void }) {
  return (
    <div className="note note--err" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
      {onDismiss ? (
        <button type="button" className="btn btn--sm" onClick={onDismiss}>
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
