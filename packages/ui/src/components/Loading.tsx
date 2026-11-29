import { Loader } from '../brand/Loader';

/**
 * A screen or a block that is waiting for something: the brand loader with a plain line under it. The box has a
 * minimum height, so the content that replaces it does not push everything around. The loader is the one status;
 * the line is only text.
 */
export function Loading({ label = 'Loading', text, size = 48 }: { label?: string; text?: string; size?: number }) {
  return (
    <div className="loading" aria-busy="true">
      <Loader size={size} label={label} />
      {text ? <p className="loading__text">{text}</p> : null}
    </div>
  );
}
