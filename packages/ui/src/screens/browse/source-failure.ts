import { RESTART_NEEDED_CODE, RESTART_NEEDED_MESSAGE, SOURCE_REFUSAL_CODES } from '@ostrel/core';

/**
 * What to say when a source call failed: the extension's own message, cleaned for display, or, when the app itself refused one of
 * the extension's requests, a plain sentence about that. `null` means "nothing better than the generic text".
 */
export type SourceFailure =
  | { kind: 'extension'; quote: string; mentionsSettings: boolean }
  | { kind: 'policy'; sentence: string; settingsHelps: boolean; /** Replaces the generic title of the error screen. */ title?: string };

const POLICY: Record<string, { sentence: string; settingsHelps: boolean; title?: string }> = {
  [RESTART_NEEDED_CODE]: { sentence: RESTART_NEEDED_MESSAGE, settingsHelps: false, title: 'Android extensions stopped' },
  BLOCKED_PRIVATE: { sentence: 'This address is on a private network and is blocked for Android extensions.', settingsHelps: false },
  INSECURE_ADDRESS: { sentence: 'This address is not https, and iOS blocks it.', settingsHelps: false },
  BLOCKED_STRICT: { sentence: 'This site is not on the allowed list in strict mode.', settingsHelps: true },
  DOWNGRADE: { sentence: 'This site redirected to an address that is not https, so the request was stopped.', settingsHelps: false },
};

const MAX_QUOTE = 200;

/**
 * One plain line from a message an extension wrote: the first line, without a leading Java class name, addresses, file
 * paths or long token-like runs, at most 200 characters. `null` when nothing readable is left.
 */
export function plainLine(raw: string): string | null {
  const first = raw.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  let s = first
    .replace(/^\s*(?:[a-z][a-z0-9_]*\.)+[A-Z][A-Za-z0-9_$]*:\s*/, '') // java.net.UnknownHostException: ...
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '')
    .replace(/(^|\s)\/\S*/g, '$1')
    .replace(/[A-Za-z0-9+_=-]{24,}/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[A-Za-z]/.test(s)) return null;
  if (s.length > MAX_QUOTE) s = `${s.slice(0, MAX_QUOTE - 1).trimEnd()}…`;
  return s;
}

/** The first `SourceError` in the error or its causes (it may have crossed a bridge and lost its class: it is told by name). */
function findSourceError(error: unknown): { message: string; code: string } | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const code = (current as { code?: unknown }).code;
    if (current.name === 'SourceError' && typeof code === 'string') return { message: current.message, code };
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export function describeSourceFailure(error: unknown): SourceFailure | null {
  const found = findSourceError(error);
  if (!found) return null;
  const policy = POLICY[found.code];
  if (policy && (SOURCE_REFUSAL_CODES.has(found.code) || found.code === RESTART_NEEDED_CODE)) return { kind: 'policy', ...policy };
  if (found.code !== 'SOURCE_ERROR') return null; // core's own source errors (limits, missing files) are not the extension speaking
  const quote = plainLine(found.message);
  return quote === null ? null : { kind: 'extension', quote, mentionsSettings: /\b(settings?|preferences?|configur\w*)\b/i.test(quote) };
}
