import { TriangleAlert } from 'lucide-react';

export type ErrorScreenProps = {
  title: string;
  detail?: string;
  /** When given, a Retry button is shown. */
  onRetry?: () => void;
};

export function ErrorScreen({ title, detail, onRetry }: ErrorScreenProps) {
  return (
    <main className="error-screen" role="alert">
      <div className="error-screen__icon">
        <TriangleAlert size={40} strokeWidth={1.5} aria-hidden="true" />
      </div>
      <h1>{title}</h1>
      {detail ? <p>{detail}</p> : null}
      {onRetry ? (
        <button type="button" className="btn btn--primary" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </main>
  );
}
