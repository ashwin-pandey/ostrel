// Chapter number recognition from a chapter name, for sources that give no number. A port of Komikku's
// ChapterRecognition (tachiyomi.domain.chapter.service), checked against its source on 2026-11-29.

const NUMBER_PATTERN = '([0-9]+)(\\.[0-9]+)?(\\.?[a-z]+)?';
/** "Mokushiroku Alice Vol.1 Ch. 4: Misrepresentation" -> 4 */
const BASIC = new RegExp(`(?<=ch\\.) *${NUMBER_PATTERN}`);
/** "Series 567: Title" -> 567 */
const NUMBER = new RegExp(NUMBER_PATTERN, 'g');
const NUMBER_ONE = new RegExp(NUMBER_PATTERN);
/** Removes "v.1 vol004 version1243 volume64 season2" style tags. */
const UNWANTED = /\b(?:v|ver|vol|version|volume|season|s)[^a-z]?[0-9]+/g;
/** "12 special" -> "12special" */
const UNWANTED_WHITESPACE = /\s(?=extra|special|omake)/g;

function fromMatch(m: RegExpMatchArray): number {
  const initial = Number(m[1]);
  return initial + fractionOf(m[2], m[3]);
}

function fractionOf(decimal: string | undefined, alpha: string | undefined): number {
  if (decimal) return Number(decimal);
  if (alpha) {
    if (alpha.includes('extra')) return 0.99;
    if (alpha.includes('omake')) return 0.98;
    if (alpha.includes('special')) return 0.97;
    const trimmed = alpha.replace(/^\.+/, '');
    if (trimmed.length === 1) {
      const n = trimmed.charCodeAt(0) - 96; // a -> 1
      return n >= 10 ? 0 : n / 10;
    }
  }
  return 0;
}

/**
 * The chapter number: the source's own when it gave a usable one, else read from the name. Returns -1 when none can
 * be found (callers store that as "no number").
 */
export function parseChapterNumber(mangaTitle: string, chapterName: string, chapterNumber?: number | null): number {
  if (chapterNumber != null && (chapterNumber === -2 || chapterNumber > -1)) return chapterNumber;

  const title = mangaTitle.toLowerCase();
  const lowered = chapterName.toLowerCase();
  const withoutTitle = title === '' ? lowered : lowered.split(title).join('');
  const clean = withoutTitle.trim().replace(/,/g, '.').replace(/-/g, '.').replace(UNWANTED_WHITESPACE, '');

  const all = [...clean.matchAll(NUMBER)];
  if (all.length === 0) return chapterNumber ?? -1;
  if (all.length > 1) {
    const name = clean.replace(UNWANTED, '');
    const basic = name.match(BASIC);
    if (basic) return fromMatch(basic);
    const first = name.match(NUMBER_ONE);
    if (first) return fromMatch(first);
  }
  return fromMatch(all[0] as RegExpMatchArray);
}
