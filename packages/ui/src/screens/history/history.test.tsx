import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { HistoryItem } from '@ostrel/core';
import { describe, expect, it, vi } from 'vitest';
import { historyItem, renderWithCore } from '../../testing/test-utils';
import { History } from './History';

const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

const at = (daysAgo: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

const setup = (items: HistoryItem[], extra: Record<string, unknown> = {}) => {
  const list = vi.fn(async (o: { search?: string; before?: number; limit: number }) => items.filter((i) => (o.search ? i.mangaTitle.toLowerCase().includes(o.search.toLowerCase()) : true) && (o.before ? i.readAt < o.before : true)).slice(0, o.limit));
  const history = { list, remove: vi.fn(async () => undefined), clear: vi.fn(async () => undefined), record: vi.fn(async () => undefined) };
  const view = renderWithCore(<History />, { overrides: { history, ...extra } as never });
  return { ...view, history };
};

describe('History', () => {
  it('groups by day, newest first, with Today and Yesterday headings', async () => {
    setup([historyItem({ id: 1, mangaId: 1, mangaTitle: 'Orbit Garden', chapterName: 'Ch. 31', readAt: at(0, 21, 14) }), historyItem({ id: 2, mangaId: 2, mangaTitle: 'Night Tide', chapterName: 'Ch. 3', readAt: at(0, 18, 2) }), historyItem({ id: 3, mangaId: 3, mangaTitle: 'Saltwater Clocks', chapterName: 'Ch. 18', readAt: at(1, 22, 40) })]);
    await screen.findByText('Orbit Garden');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Today', 'Yesterday']);
    const today = screen.getByRole('list', { name: 'Today' });
    expect(within(today).getAllByRole('listitem').map((li) => li.querySelector('.t')?.textContent)).toEqual(['Orbit Garden', 'Night Tide']);
    expect(within(today).getByText(/Ch\. 31 · /)).toBeInTheDocument();
  });

  it('older days are headed with their date', async () => {
    setup([historyItem({ readAt: at(10, 12) })]);
    const heading = (await screen.findAllByRole('heading', { level: 2 }))[0]!;
    expect(heading.textContent).not.toMatch(/Today|Yesterday/);
    expect(heading.textContent).toMatch(/\d{4}/);
  });

  it('the play button resumes the chapter in the reader', async () => {
    setup([historyItem({ id: 1, chapterId: 31, mangaId: 7, mangaTitle: 'Orbit Garden', chapterName: 'Chapter 31', readAt: at(0, 9) })]);
    const play = await screen.findByRole('link', { name: 'Resume Orbit Garden, Chapter 31' });
    expect(play).toHaveAttribute('href', '/manga/7/read/31');
  });

  it('tapping the title opens the series', async () => {
    setup([historyItem({ mangaId: 7, mangaTitle: 'Orbit Garden', readAt: at(0, 9) })]);
    expect(await screen.findByRole('link', { name: 'Orbit Garden' })).toHaveAttribute('href', '/manga/7');
  });

  it('the search box says what it searches', async () => {
    setup([historyItem({ mangaId: 7, mangaTitle: 'Orbit Garden', readAt: at(0, 9) })]);
    await screen.findByRole('link', { name: 'Orbit Garden' });
    expect(screen.getByPlaceholderText('Search history')).toBeInTheDocument();
  });

  it('searching asks core for matching titles', async () => {
    const { history } = setup([historyItem({ id: 1, mangaId: 1, mangaTitle: 'Orbit Garden', readAt: at(0, 9) }), historyItem({ id: 2, mangaId: 2, mangaTitle: 'Night Tide', readAt: at(0, 8) })]);
    await screen.findByText('Night Tide');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search history' }), 'orbit');
    await waitFor(() => expect(screen.queryByText('Night Tide')).toBeNull());
    expect(history.list).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'orbit' }));
    expect(screen.getByText('Orbit Garden')).toBeInTheDocument();
  });

  it('a search with no match says so and offers no clear button state change', async () => {
    setup([historyItem({ readAt: at(0, 9) })]);
    await screen.findByText('Orbit Garden');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search history' }), 'zzz');
    expect(await screen.findByText('No matches')).toBeInTheDocument();
  });

  it('removes one entry', async () => {
    const { history } = setup([historyItem({ id: 9, mangaTitle: 'Orbit Garden', readAt: at(0, 9) })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Orbit Garden from history' }));
    await waitFor(() => expect(history.remove).toHaveBeenCalledWith(9));
  });

  it('clearing history needs a confirmation and Cancel clears nothing', async () => {
    const { history } = setup([historyItem({ readAt: at(0, 9) })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Clear history' }));
    const dialog = screen.getByRole('dialog', { name: 'Clear all history?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(history.clear).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(history.clear).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Nothing read yet')).toBeInTheDocument();
  });

  it('an empty history shows the empty state, not a blank screen', async () => {
    setup([]);
    expect(await screen.findByText('Nothing read yet')).toBeInTheDocument();
  });

  it('loads older entries with the last readAt as the cursor', async () => {
    const items = Array.from({ length: 60 }, (_, i) => historyItem({ id: i + 1, chapterId: 200 + i, mangaId: 500 + i, mangaTitle: `Series ${i + 1}`, readAt: at(0, 12) - i * 1000 }));
    const { history } = setup(items);
    await screen.findByText('Series 1');
    expect(screen.queryByText('Series 60')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Series 60')).toBeInTheDocument();
    expect(history.list).toHaveBeenLastCalledWith(expect.objectContaining({ before: items[49]!.readAt }));
  });

  it('a failed load shows a retryable error', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue([historyItem({ readAt: at(0, 9) })]);
    renderWithCore(<History />, { overrides: { history: { list, remove: async () => undefined, clear: async () => undefined, record: async () => undefined } } as never });
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Orbit Garden')).toBeInTheDocument();
  });

  it('has no axe violations', async () => {
    const { container } = setup([historyItem({ readAt: at(0, 9) })]);
    await screen.findByText('Orbit Garden');
    expect(await run(container)).toEqual([]);
  });

  it('shows the series poster, not just its first letter, when the cover has loaded', async () => {
    const load = vi.fn().mockResolvedValue({ path: 'covers/a.jpg', mime: 'image/jpeg', size: 1 });
    const items = [historyItem({ id: 1, mangaId: 1, sourceId: 7, mangaTitle: 'Orbit Garden', coverUrl: 'https://img.example.invalid/c.jpg', readAt: at(0, 9) })];
    const history = { list: vi.fn(async () => items), remove: vi.fn(), clear: vi.fn(), record: vi.fn() };
    const { container } = renderWithCore(<History />, { overrides: { history, images: { load } } as never, platform: { fileUrl: (p: string) => `app://${p}` } });
    await screen.findByText('Orbit Garden');
    await waitFor(() => expect(container.querySelector('.crow .cv img')).toHaveAttribute('src', 'app://covers/a.jpg'));
  });
});
