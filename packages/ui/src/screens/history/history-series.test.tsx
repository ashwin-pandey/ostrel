import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { HistoryItem } from '@ostrel/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyItem, renderWithCore } from '../../testing/test-utils';
import { History } from './History';

afterEach(cleanup);
const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const at = (daysAgo: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

const setup = (items: HistoryItem[]) => {
  const list = vi.fn(async (o: { search?: string; before?: number; limit: number }) => items.filter((i) => (o.search ? i.mangaTitle.toLowerCase().includes(o.search.toLowerCase()) : true) && (o.before ? i.readAt < o.before : true)).sort((a, b) => b.readAt - a.readAt).slice(0, o.limit));
  const history = { list, remove: vi.fn(async () => undefined), clear: vi.fn(async () => undefined), record: vi.fn(async () => undefined) };
  return { ...renderWithCore(<History />, { overrides: { history } as never }), history };
};

// One series, three chapters read on three days, and another series.
const items = [
  historyItem({ id: 1, mangaId: 7, chapterId: 33, mangaTitle: 'Orbit Garden', chapterName: 'Chapter 33', readAt: at(0, 21, 14) }),
  historyItem({ id: 2, mangaId: 7, chapterId: 32, mangaTitle: 'Orbit Garden', chapterName: 'Chapter 32', readAt: at(1, 22, 5) }),
  historyItem({ id: 3, mangaId: 7, chapterId: 31, mangaTitle: 'Orbit Garden', chapterName: 'Chapter 31', readAt: at(3, 20, 40) }),
  historyItem({ id: 4, mangaId: 9, chapterId: 90, mangaTitle: 'Night Tide', chapterName: 'Chapter 3', readAt: at(0, 18, 2) }),
];

describe('History shows one row per series', () => {
  it('a series read over several days is one row, in the day of its latest chapter, with that chapter', async () => {
    setup(items);
    await screen.findByText('Night Tide');
    const rows = screen.getAllByRole('listitem').filter((li) => li.classList.contains('crow'));
    expect(rows.map((li) => li.querySelector('.t')?.textContent)).toEqual(['Orbit Garden', 'Night Tide']);
    const today = screen.getByRole('list', { name: 'Today' });
    expect(within(today).getByText(/Chapter 33 · /)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Yesterday' })).toBeNull(); // Chapter 32 is not a row of its own
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Today']);
  });

  it('tapping the play button resumes the chapter read last', async () => {
    setup(items);
    expect(await screen.findByRole('link', { name: 'Resume Orbit Garden, Chapter 33' })).toHaveAttribute('href', '/manga/7/read/33');
    expect(screen.queryByRole('link', { name: 'Resume Orbit Garden, Chapter 32' })).toBeNull();
  });

  it('the earlier chapters are behind an expandable button with their count, and each resumes its own chapter', async () => {
    setup(items);
    const button = await screen.findByRole('button', { name: 'Earlier chapters (2)' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Chapter 32')).toBeNull();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const earlier = within(document.getElementById(button.getAttribute('aria-controls')!)!);
    expect(earlier.getByRole('link', { name: 'Chapter 32' })).toHaveAttribute('href', '/manga/7/read/32');
    expect(earlier.getByRole('link', { name: 'Chapter 31' })).toHaveAttribute('href', '/manga/7/read/31');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Chapter 32' })).toBeNull();
  });

  it('a series with one entry has no Earlier chapters button', async () => {
    setup(items);
    await screen.findByText('Night Tide');
    const night = screen.getByText('Night Tide').closest('li')!;
    expect(within(night).queryByRole('button', { name: /Earlier chapters/ })).toBeNull();
  });

  it('removing a series row removes all of its entries from the history', async () => {
    const { history } = setup(items);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Orbit Garden from history' }));
    await waitFor(() => expect(history.remove).toHaveBeenCalledTimes(3));
    expect(history.remove.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual([1, 2, 3]);
    await waitFor(() => expect(screen.queryByText('Orbit Garden')).toBeNull());
    expect(screen.getByText('Night Tide')).toBeInTheDocument();
  });

  it('Clear history still clears everything', async () => {
    const { history } = setup(items);
    await userEvent.click(await screen.findByRole('button', { name: 'Clear history' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(history.clear).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Nothing read yet')).toBeInTheDocument());
  });

  it('a search is grouped by series too', async () => {
    setup(items);
    await screen.findByText('Night Tide');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search history' }), 'orbit');
    await waitFor(() => expect(screen.queryByText('Night Tide')).toBeNull());
    expect(screen.getAllByText('Orbit Garden')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Earlier chapters (2)' })).toBeInTheDocument();
  });

  it('chapters of one series that come on a later page join its row', async () => {
    const many = Array.from({ length: 50 }, (_, i) => historyItem({ id: 100 + i, mangaId: 100 + i, chapterId: 1000 + i, mangaTitle: `Series ${i}`, chapterName: 'Chapter 1', readAt: at(0, 12) - i * 60_000 }));
    const older = historyItem({ id: 999, mangaId: 100, chapterId: 5, mangaTitle: 'Series 0', chapterName: 'Chapter 0', readAt: at(2, 9) });
    setup([...many, older]);
    await screen.findByText('Series 0');
    expect(screen.queryByRole('button', { name: /Earlier chapters/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('button', { name: 'Earlier chapters (1)' })).toBeInTheDocument();
    expect(screen.getAllByText('Series 0')).toHaveLength(1);
  });

  it('has no accessibility violations, collapsed or expanded', async () => {
    const { container } = setup(items);
    await screen.findByText('Night Tide');
    expect(await run(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Earlier chapters (2)' }));
    expect(await run(container)).toEqual([]);
  });
});
