import { extensionFor } from '../images/magic';

/** Downloads live in Application Support (never Caches), one directory per chapter. */
export const DOWNLOADS_ROOT = 'downloads';

export const downloadDir = (mangaId: number, chapterId: number): string => `${DOWNLOADS_ROOT}/${mangaId}/${chapterId}`;

/** `<dir>/NNNN` (index from 1, four digits): the page path without an extension, which `fetchInto` completes. */
export const pageBase = (dir: string, index: number): string => `${dir}/${String(index).padStart(4, '0')}`;

/** `<dir>/NNNN.<ext>` with the extension of the sniffed type. */
export const pageFile = (dir: string, index: number, mime: string): string => `${pageBase(dir, index)}.${extensionFor(mime) ?? 'bin'}`;

/** Where a page is written before it is atomically renamed into place. (The plan's `partialDir` is a file here: temp files sit next to their page.) */
export const partialFile = (dir: string, index: number): string => `${pageBase(dir, index)}.partial`;
