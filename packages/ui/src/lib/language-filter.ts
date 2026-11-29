import { languageName } from './format';

/** "pt-BR" and "zh-Hans-CN" become "pt" and "zh": sources are listed by language only. */
export const baseLanguage = (tag: string): string => tag.split(/[-_]/)[0]!.toLowerCase();

/**
 * Which languages to show first in a repository: the phone's languages plus "all" (a multi-language source) when the repository
 * offers them. `[]` means show everything, which is also the answer when no phone language is offered.
 */
export function defaultLanguages(offered: string[], preferred: string[]): string[] {
  const wanted = new Set(preferred.map(baseLanguage));
  if (!offered.some((o) => wanted.has(o))) return [];
  const picked = offered.filter((o) => wanted.has(o) || o === 'all');
  return picked.length === offered.length ? [] : picked;
}

/** "All languages", "English", or "English +2": the choice in a few words. Languages the repository no longer offers are ignored. */
export function languageSummary(selected: string[], offered: string[]): string {
  const chosen = selected.filter((s) => offered.includes(s));
  if (chosen.length === 0 || chosen.length === offered.length) return 'All languages';
  const names = chosen.map(languageName).sort((a, b) => a.localeCompare(b));
  return names.length === 1 ? names[0]! : `${names[0]!} +${names.length - 1}`;
}

/** Nothing chosen shows everything; otherwise a source shows when it has any chosen language. */
export const matchesLanguages = (selected: string[], sourceLanguages: string[]): boolean => selected.length === 0 || sourceLanguages.some((l) => selected.includes(l));

const storageKey = (repoId: number) => `ostrel:repo-languages:${repoId}`;

/** The choice remembered for one repository (a per-viewer convenience kept on this device), or null when none was made. */
export function readRepoLanguages(repoId: number): string[] | null {
  try {
    const raw = localStorage.getItem(storageKey(repoId));
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : null;
  } catch {
    return null;
  }
}

export function writeRepoLanguages(repoId: number, languages: string[]): void {
  try {
    localStorage.setItem(storageKey(repoId), JSON.stringify(languages));
  } catch {
    /* the choice then lasts until the screen closes */
  }
}
