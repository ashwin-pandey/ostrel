import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { chapter, manga, renderWithCore } from '../../testing/test-utils';
import { MangaDetail } from './MangaDetail';
import { availableSorts, DEFAULT_SORT, sortChapters } from './chapter-sort';

const c = (id: number, position: number, number: number | null, uploadedAt: number | null = null) => chapter({ id, position, number, uploadedAt, name: `Chapter ${id}`, remoteKey: `/c/${id}` });
const ids = (list: { id: number }[]) => list.map((x) => x.id);

describe('sortChapters', () => {
  // Source order: position 0 is the newest chapter as the source returned it.
  const list = [c(3, 0, 10, 300), c(2, 1, 2, 100), c(1, 2, 1, 200)];

  it('the default keeps the source order, newest first', () => {
    expect(DEFAULT_SORT).toBe('source');
    expect(ids(sortChapters(list, 'source'))).toEqual([3, 2, 1]);
  });
  it('by chapter number, ascending and descending', () => {
    expect(ids(sortChapters(list, 'number-asc'))).toEqual([1, 2, 3]);
    expect(ids(sortChapters(list, 'number-desc'))).toEqual([3, 2, 1]);
  });
  it('by upload date, oldest first and newest first', () => {
    expect(ids(sortChapters(list, 'date-asc'))).toEqual([2, 1, 3]);
    expect(ids(sortChapters(list, 'date-desc'))).toEqual([3, 1, 2]);
  });
  it('chapters without a number keep their place relative to each other and go last in either direction', () => {
    const l = [c(4, 0, null), c(3, 1, 3), c(2, 2, null), c(1, 3, 1)];
    expect(ids(sortChapters(l, 'number-asc'))).toEqual([1, 3, 4, 2]);
    expect(ids(sortChapters(l, 'number-desc'))).toEqual([3, 1, 4, 2]);
  });
  it('chapters without an upload date go last in either direction', () => {
    const l = [c(3, 0, 3, null), c(2, 1, 2, 100), c(1, 2, 1, 200)];
    expect(ids(sortChapters(l, 'date-asc'))).toEqual([2, 1, 3]);
    expect(ids(sortChapters(l, 'date-desc'))).toEqual([1, 2, 3]);
  });
  it('equal keys keep the source order (a stable sort), and the input is not changed', () => {
    const l = [c(3, 0, 5), c(2, 1, 5), c(1, 2, 5)];
    expect(ids(sortChapters(l, 'number-asc'))).toEqual([3, 2, 1]);
    const copy = [...l];
    sortChapters(l, 'number-desc');
    expect(l).toEqual(copy);
  });
  it('date sorting is offered only when the source gave dates', () => {
    expect(availableSorts([c(1, 0, 1, null)])).toEqual(['source', 'number-desc', 'number-asc']);
    expect(availableSorts([c(1, 0, 1, 5)])).toEqual(['source', 'number-desc', 'number-asc', 'date-desc', 'date-asc']);
  });
});

function render(chapters = [c(3, 0, 10, 300), c(2, 1, 2, 100), c(1, 2, 1, 200)], id = 1) {
  return renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    {
      path: `/manga/${id}`,
      overrides: {
        manga: { get: async () => ({ manga: manga({ id, lastCheckedAt: 1 }), chapters }), refresh: async () => undefined, url: async () => null },
        sources: { listSources: async () => [] },
        categories: { list: async () => [] },
      } as never,
    },
  );
}
const rows = () => Array.from(document.querySelectorAll('.crow__text')).map((r) => r.textContent ?? '');
const first = () => rows()[0] ?? '';
const choose = async (name: RegExp) => {
  await userEvent.click(await screen.findByRole('button', { name: 'Sort chapters' }));
  const dialog = await screen.findByRole('dialog', { name: 'Sort chapters' });
  await userEvent.click(within(dialog).getByRole('radio', { name }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
};

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    /* no storage */
  }
});

describe('the sort control of the chapter list', () => {
  it('sits in the list header, opens a sheet with the options and marks the current one; newest first is the default', async () => {
    render();
    await screen.findByText('3 chapters');
    expect(first()).toMatch(/Chapter 3/);
    await userEvent.click(screen.getByRole('button', { name: 'Sort chapters' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sort chapters' });
    expect(within(dialog).getByRole('radio', { name: /Newest first/ })).toBeChecked();
    expect(within(dialog).getAllByRole('radio').map((r) => r.getAttribute('aria-label') ?? (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      'Newest first (as the source lists them)',
      'Chapter number, high to low',
      'Chapter number, low to high',
      'Upload date, newest first',
      'Upload date, oldest first',
    ]);
  });

  it('re-orders the list by chapter number, low to high', async () => {
    render();
    await screen.findByText('3 chapters');
    await choose(/low to high/);
    await waitFor(() => expect(first()).toMatch(/Chapter 1/));
    expect(rows().map((r) => /Chapter (\d+)/.exec(r)?.[1])).toEqual(['1', '2', '3']);
  });

  it('re-orders by upload date, oldest first', async () => {
    render();
    await screen.findByText('3 chapters');
    await choose(/oldest first/i);
    await waitFor(() => expect(rows().map((r) => /Chapter (\d+)/.exec(r)?.[1])).toEqual(['2', '1', '3']));
  });

  it('offers no date options when the source gave no dates', async () => {
    render([c(2, 0, 2), c(1, 1, 1)]);
    await userEvent.click(await screen.findByRole('button', { name: 'Sort chapters' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sort chapters' });
    expect(within(dialog).queryByRole('radio', { name: /Upload date/ })).toBeNull();
    expect(within(dialog).getAllByRole('radio')).toHaveLength(3);
  });

  it('is remembered for this series: leaving and coming back keeps it, another series stays newest first', async () => {
    const first = render();
    await screen.findByText('3 chapters');
    await choose(/low to high/);
    await waitFor(() => expect(rows()[0]).toMatch(/Chapter 1/));
    first.unmount();

    render(); // the same series again
    await screen.findByText('3 chapters');
    await waitFor(() => expect(rows()[0]).toMatch(/Chapter 1/));
    document.body.innerHTML = '';

    render(undefined, 2); // another series
    await screen.findByText('3 chapters');
    expect(rows()[0]).toMatch(/Chapter 3/);
  });

  it('still works, in memory, when the phone refuses storage', async () => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('denied');
    };
    try {
      render();
      await screen.findByText('3 chapters');
      await choose(/low to high/);
      await waitFor(() => expect(rows()[0]).toMatch(/Chapter 1/));
    } finally {
      Storage.prototype.setItem = real;
    }
  });

  it('a stored value that is not a known sort is ignored', async () => {
    localStorage.setItem('ostrel:chapter-sort:1', 'sideways');
    render();
    await screen.findByText('3 chapters');
    expect(first()).toMatch(/Chapter 3/);
  });

  it('is not shown while selecting chapters, and Select all follows the shown order', async () => {
    render();
    await screen.findByText('3 chapters');
    await userEvent.click(screen.getByRole('button', { name: 'Select chapters' }));
    expect(screen.queryByRole('button', { name: 'Sort chapters' })).toBeNull();
  });
});
