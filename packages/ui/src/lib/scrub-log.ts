/** The most lines a copied diagnostics log carries. */
export const LOG_LINES = 200;

/**
 * Makes a diagnostics log fit to paste into a report: addresses, file paths and long token-like runs are removed (the app
 * scrubs each line when it writes it; this is the second pass), and only the newest lines are kept.
 */
export function scrubLog(text: string, lines = LOG_LINES): string {
  return text
    .split(/\r?\n/)
    .map((line) =>
      line
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '')
        .replace(/(^|\s)\/\S*/g, '$1')
        .replace(/[A-Za-z0-9+_=-]{24,}/g, '')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .filter((l) => l !== '')
    .slice(-lines)
    .join('\n');
}
