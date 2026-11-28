export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="note note--err" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}
