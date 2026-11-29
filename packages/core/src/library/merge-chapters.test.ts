import type { SChapter } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import type { Chapter } from '../core-api';
import { EmptyChapterListError, mergeChapters } from './merge-chapters';

const NOW = 1_700_000_000_000;

function ch(over: Partial<Chapter> & { id: number; remoteKey: string }): Chapter {
  return {
    mangaId: 1,
    name: `Chapter ${over.remoteKey}`,
    number: null,
    scanlator: null,
    uploadedAt: null,
    read: false,
    bookmark: false,
    lastPageRead: 0,
    downloaded: false,
    missing: false,
    position: 0,
    ...over,
  };
}
const sc = (key: string, over: Partial<SChapter> = {}): SChapter => ({ key, name: `Chapter ${key}`, ...over });

describe('mergeChapters', () => {
  it('keeps read, bookmark and last_page_read for a matching remote_key (no patch touches them)', () => {
    const existing = [ch({ id: 1, remoteKey: 'a', read: true, bookmark: true, lastPageRead: 9, position: 0 })];
    const r = mergeChapters(existing, [sc('a')], NOW);
    expect(r.remove).toEqual([]);
    expect(r.insert).toEqual([]);
    for (const p of r.update) {
      expect(p).not.toHaveProperty('read');
      expect(p).not.toHaveProperty('bookmark');
      expect(p).not.toHaveProperty('lastPageRead');
    }
  });

  it('inserts unseen chapters and returns newCount', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a', position: 1 })], [sc('b'), sc('a')], NOW);
    expect(r.insert.map((c) => c.remoteKey)).toEqual(['b']);
    expect(r.newCount).toBe(1);
  });

  it('fetched order defines position (0 is the newest as returned)', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a', position: 0 })], [sc('c'), sc('b'), sc('a')], NOW);
    expect(r.insert.map((c) => [c.remoteKey, c.position])).toEqual([
      ['c', 0],
      ['b', 1],
    ]);
    expect(r.update).toEqual([{ id: 1, position: 2 }]);
  });

  it('writes no patch for an unchanged chapter', () => {
    const existing = [ch({ id: 1, remoteKey: 'a', name: 'Chapter a', number: 1, position: 0 })];
    const r = mergeChapters(existing, [sc('a', { number: 1 })], NOW);
    expect(r.update).toEqual([]);
  });

  it('an unread, undownloaded chapter missing from the source is removed', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a' }), ch({ id: 2, remoteKey: 'b', position: 1 })], [sc('a')], NOW);
    expect(r.remove).toEqual([2]);
    expect(r.markMissing).toEqual([]);
  });

  it('a downloaded chapter missing from the source is kept with missing=1', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a' }), ch({ id: 2, remoteKey: 'b', position: 1, downloaded: true })], [sc('a')], NOW);
    expect(r.remove).toEqual([]);
    expect(r.markMissing).toEqual([2]);
  });

  it('a read chapter missing from the source is kept with missing=1', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a' }), ch({ id: 2, remoteKey: 'b', position: 1, read: true })], [sc('a')], NOW);
    expect(r.remove).toEqual([]);
    expect(r.markMissing).toEqual([2]);
  });

  it('a bookmarked chapter missing from the source is kept with missing=1', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a' }), ch({ id: 2, remoteKey: 'b', position: 1, bookmark: true })], [sc('a')], NOW);
    expect(r.remove).toEqual([]);
    expect(r.markMissing).toEqual([2]);
  });

  it('a chapter already marked missing is not reported again', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a' }), ch({ id: 2, remoteKey: 'b', position: 1, read: true, missing: true })], [sc('a')], NOW);
    expect(r.markMissing).toEqual([]);
    expect(r.remove).toEqual([]);
  });

  it('a missing chapter that comes back clears the missing flag and keeps its read state', () => {
    const r = mergeChapters([ch({ id: 2, remoteKey: 'b', read: true, missing: true, position: 3 })], [sc('b')], NOW);
    expect(r.update).toEqual([{ id: 2, missing: false, position: 0 }]);
    expect(r.remove).toEqual([]);
  });

  it('duplicate remote_key in the fetched list keeps the first', () => {
    const r = mergeChapters([], [sc('a', { name: 'First' }), sc('a', { name: 'Second' }), sc('b')], NOW);
    expect(r.insert.map((c) => [c.remoteKey, c.name, c.position])).toEqual([
      ['a', 'First', 0],
      ['b', 'Chapter b', 1],
    ]);
    expect(r.newCount).toBe(2);
  });

  it('same key with a new number updates the number and keeps read state', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a', number: 1, read: true })], [sc('a', { number: 2 })], NOW);
    expect(r.update).toEqual([{ id: 1, number: 2 }]);
    expect(r.remove).toEqual([]);
  });

  it('two chapters with the same number and different keys are both kept', () => {
    const r = mergeChapters([ch({ id: 1, remoteKey: 'a', number: 5, position: 1 })], [sc('b', { number: 5 }), sc('a', { number: 5 })], NOW);
    expect(r.insert.map((c) => c.remoteKey)).toEqual(['b']);
    expect(r.remove).toEqual([]);
  });

  it('an empty fetched list with existing chapters throws EmptyChapterListError', () => {
    expect(() => mergeChapters([ch({ id: 1, remoteKey: 'a' })], [], NOW)).toThrow(EmptyChapterListError);
  });

  it('an empty fetched list with no existing chapters is a no-op', () => {
    expect(mergeChapters([], [], NOW)).toEqual({ insert: [], update: [], remove: [], markMissing: [], newCount: 0 });
  });

  it('updates a changed name, scanlator and upload time but keeps the old upload time when the source gives none', () => {
    const existing = [ch({ id: 1, remoteKey: 'a', name: 'Old', scanlator: 'X', uploadedAt: 5 })];
    const changed = mergeChapters(existing, [sc('a', { name: 'New', scanlator: 'Y', uploadedAt: 9 })], NOW);
    expect(changed.update).toEqual([{ id: 1, name: 'New', scanlator: 'Y', uploadedAt: 9 }]);
    const silent = mergeChapters(existing, [sc('a', { name: 'Old', scanlator: 'X' })], NOW);
    expect(silent.update).toEqual([]);
  });

  it('new chapters without an upload time get now', () => {
    const r = mergeChapters([], [sc('a'), sc('b', { uploadedAt: 77 })], NOW);
    expect(r.insert.map((c) => c.uploadedAt)).toEqual([NOW, 77]);
  });

  describe('found_at for the Updates feed', () => {
    it('chapters inserted into an empty series get found_at NULL (the first fetch never reaches the feed)', () => {
      const r = mergeChapters([], [sc('b'), sc('a')], NOW);
      expect(r.insert.map((c) => c.foundAt)).toEqual([null, null]);
    });

    it('later new chapters get found_at now', () => {
      const r = mergeChapters([ch({ id: 1, remoteKey: 'a', position: 1 })], [sc('c'), sc('b'), sc('a')], NOW);
      expect(r.insert.map((c) => [c.remoteKey, c.foundAt])).toEqual([['c', NOW], ['b', NOW]]);
    });

    it('a series whose only stored chapters are flagged missing still counts as having chapters', () => {
      const r = mergeChapters([ch({ id: 1, remoteKey: 'old', missing: true, read: true })], [sc('new')], NOW);
      expect(r.insert[0]?.foundAt).toBe(NOW);
    });
  });

  describe('chapter number recognition', () => {
    it('reads the number from the name when the source gives none', () => {
      const r = mergeChapters([], [sc('a', { name: 'Ch.12.5: Title' }), sc('b', { name: 'Chapter 3' })], NOW, { mangaTitle: 'Example Series' });
      expect(r.insert.map((c) => c.number)).toEqual([12.5, 3]);
    });

    it('prefers the number the source gave', () => {
      const r = mergeChapters([], [sc('a', { name: 'Ch.12', number: 30 })], NOW);
      expect(r.insert[0]?.number).toBe(30);
    });

    it('stores null when no number can be found', () => {
      const r = mergeChapters([], [sc('a', { name: 'Prologue' })], NOW);
      expect(r.insert[0]?.number).toBeNull();
    });

    it('removes the series title before reading the number', () => {
      const r = mergeChapters([], [sc('a', { name: 'Ayame 14 1 - The summer' })], NOW, { mangaTitle: 'Ayame 14' });
      expect(r.insert[0]?.number).toBe(1);
    });

    it('an existing chapter whose recognised number changed is patched', () => {
      const existing = [ch({ id: 1, remoteKey: 'a', name: 'Chapter 4', number: 4 })];
      const r = mergeChapters(existing, [sc('a', { name: 'Chapter 4.5' })], NOW);
      expect(r.update).toEqual([{ id: 1, name: 'Chapter 4.5', number: 4.5 }]);
    });
  });
});
