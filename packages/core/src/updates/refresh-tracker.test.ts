import { describe, expect, it } from 'vitest';
import type { MangaService } from '../core-api';
import { trackRefreshes } from './refresh-tracker';

function fake() {
  const pending: { id: number; resolve(): void; reject(e: unknown): void }[] = [];
  const manga = {
    refresh: (id: number) => new Promise((resolve, reject) => pending.push({ id, resolve: () => resolve({ manga: {}, chapters: [], newCount: 0 }), reject })),
    get: async () => ({ manga: {}, chapters: [] }),
  } as unknown as MangaService;
  return { manga, pending };
}

describe('trackRefreshes', () => {
  it('reports a series as being refreshed from the call until it settles', async () => {
    const f = fake();
    const t = trackRefreshes(f.manga);
    expect(t.isRefreshing(1)).toBe(false);
    const p = t.manga.refresh(1);
    expect(t.isRefreshing(1)).toBe(true);
    expect(t.isRefreshing(2)).toBe(false);
    f.pending[0]?.resolve();
    await p;
    expect(t.isRefreshing(1)).toBe(false);
  });

  it('also clears after a failure, and the failure still reaches the caller', async () => {
    const f = fake();
    const t = trackRefreshes(f.manga);
    const p = t.manga.refresh(1);
    f.pending[0]?.reject(new Error('boom'));
    await expect(p).rejects.toThrow('boom');
    expect(t.isRefreshing(1)).toBe(false);
  });

  it('two overlapping refreshes of one series keep it marked until both finish', async () => {
    const f = fake();
    const t = trackRefreshes(f.manga);
    const a = t.manga.refresh(1);
    const b = t.manga.refresh(1);
    f.pending[0]?.resolve();
    await a;
    expect(t.isRefreshing(1)).toBe(true);
    f.pending[1]?.resolve();
    await b;
    expect(t.isRefreshing(1)).toBe(false);
  });

  it('every other method is the wrapped service unchanged', async () => {
    const f = fake();
    expect(await trackRefreshes(f.manga).manga.get(1)).toEqual({ manga: {}, chapters: [] });
  });
});
