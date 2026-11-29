/**
 * The only texts `download.error` (and so `DownloadItem.error`) ever holds: short, plain, fixed. The UI shows them as
 * "Failed: <reason>". Raw source messages, addresses and stack text never go here; the technical detail goes to the
 * optional `log` of the download service (the shell's error log).
 */
export const REASON = {
  TIMEOUT: 'The source stopped answering',
  OFFLINE: 'No connection',
  BUSY: 'The source is having trouble, try again later',
  NOT_FOUND: 'A page was not found on the site',
  REFUSED: 'The source refused the request',
  BLOCKED: 'A page address was blocked',
  SOURCE_ERROR: 'The source reported an error',
  SOURCE_DISABLED: 'The source was disabled',
  NO_PAGES: 'The chapter has no pages',
  BAD_PAGE_LIST: 'The source sent an unusable page list',
  BAD_IMAGE: 'A page was not a usable image',
  FILES_MISSING: 'Downloaded files are missing',
  NOT_SAVED: 'The download could not be saved',
  UNKNOWN: 'The download failed',
} as const;

export const badPageReason = (index: number): string => `Page ${index} is not a usable image`;
