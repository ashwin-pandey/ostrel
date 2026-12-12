/**
 * Whether a native error means the disk is full: our plugins reject with the code `STORAGE_FULL`; the stock Filesystem
 * plugin (POSIX ENOSPC, NSFileWriteOutOfSpaceError) only gives a message.
 */
export function isStorageFull(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (err?.code === 'STORAGE_FULL' || err?.code === 'ENOSPC') return true;
  return typeof err?.message === 'string' && /no space left|not enough space|out of space|isn.t enough space|disk (is )?full/i.test(err.message);
}
