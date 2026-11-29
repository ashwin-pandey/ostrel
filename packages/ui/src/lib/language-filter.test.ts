import { afterEach, describe, expect, it } from 'vitest';
import { baseLanguage, defaultLanguages, languageSummary, matchesLanguages, readRepoLanguages, writeRepoLanguages } from './language-filter';

afterEach(() => localStorage.clear());

describe('defaultLanguages', () => {
  it('is the phone languages plus "all" when the repository offers them', () => {
    expect(defaultLanguages(['en', 'es', 'fr', 'all'], ['en-US', 'de-DE'])).toEqual(['en', 'all']);
  });
  it('leaves "all" out when the repository does not offer it', () => {
    expect(defaultLanguages(['en', 'es'], ['es-MX'])).toEqual(['es']);
  });
  it('shows everything ([]) when none of the phone languages is offered, or when they cover all of it', () => {
    expect(defaultLanguages(['ja', 'ko', 'all'], ['en-US'])).toEqual([]);
    expect(defaultLanguages(['en', 'all'], ['en'])).toEqual([]);
    expect(defaultLanguages(['en', 'es'], [])).toEqual([]);
  });
  it('compares the language part only, whatever the region or script', () => {
    expect(baseLanguage('pt-BR')).toBe('pt');
    expect(baseLanguage('zh-Hans-CN')).toBe('zh');
    expect(baseLanguage('en')).toBe('en');
    expect(defaultLanguages(['pt', 'es'], ['pt-BR', 'pt-PT'])).toEqual(['pt']);
  });
});

describe('languageSummary', () => {
  const offered = ['en', 'es', 'fr', 'ja'];
  it('says "All languages" for nothing chosen, or everything chosen', () => {
    expect(languageSummary([], offered)).toBe('All languages');
    expect(languageSummary(['en', 'es', 'fr', 'ja'], offered)).toBe('All languages');
  });
  it('names one language, or the first and how many more', () => {
    expect(languageSummary(['en'], offered)).toBe('English');
    expect(languageSummary(['es', 'en', 'fr'], offered)).toBe('English +2');
  });
  it('ignores a remembered language the repository no longer offers', () => {
    expect(languageSummary(['en', 'xx'], offered)).toBe('English');
    expect(languageSummary(['xx'], offered)).toBe('All languages');
  });
});

describe('matchesLanguages', () => {
  it('shows everything when nothing is chosen, otherwise a source with any chosen language', () => {
    expect(matchesLanguages([], ['en'])).toBe(true);
    expect(matchesLanguages(['en'], ['en', 'es'])).toBe(true);
    expect(matchesLanguages(['fr'], ['en', 'es'])).toBe(false);
  });
});

describe('the remembered choice, per repository', () => {
  it('is read back for the same repository only', () => {
    expect(readRepoLanguages(1)).toBeNull();
    writeRepoLanguages(1, ['en', 'es']);
    expect(readRepoLanguages(1)).toEqual(['en', 'es']);
    expect(readRepoLanguages(2)).toBeNull();
  });
  it('remembers "everything" as a choice of its own', () => {
    writeRepoLanguages(1, []);
    expect(readRepoLanguages(1)).toEqual([]);
  });
  it('ignores damaged storage', () => {
    localStorage.setItem('ostrel:repo-languages:1', '{not json');
    expect(readRepoLanguages(1)).toBeNull();
    localStorage.setItem('ostrel:repo-languages:1', JSON.stringify([1, 'en']));
    expect(readRepoLanguages(1)).toBeNull();
  });
  it('a refused storage never throws', () => {
    const spy = Object.getPrototypeOf(localStorage) as Storage;
    const set = spy.setItem;
    spy.setItem = () => { throw new Error('denied'); };
    try {
      expect(() => writeRepoLanguages(1, ['en'])).not.toThrow();
    } finally {
      spy.setItem = set;
    }
  });
});
