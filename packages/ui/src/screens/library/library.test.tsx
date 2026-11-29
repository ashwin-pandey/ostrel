import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { LibraryItem, LibraryQuery } from '@ostrel/core';
import { describe, expect, it, vi } from 'vitest';
import { category, libraryItem, pkgRow, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { Library } from './Library';

const settings = (values: Record<string, unknown> = {}) => ({
  get: vi.fn(async (key: string) => (key in values ? values[key] : key === 'hideNsfw' ? true : key === 'libraryGridColumns' ? 3 : undefined)),
  set: vi.fn(async () => undefined),
  subscribe: () => () => undefined,
});

const base = (items: LibraryItem[] = [libraryItem()], extra: Record<string, unknown> = {}) => ({
  library: { list: vi.fn<(q: LibraryQuery) => Promise<LibraryItem[]>>(async () => items) },
  categories: { list: async () => [category()] },
  sources: { list: async () => [pkgRow()] },
  settings: settings(),
  ...extra,
});

const lastQuery = (list: ReturnType<typeof vi.fn>): LibraryQuery => list.mock.calls.at(-1)![0] as LibraryQuery;
const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

describe('Library', () => {
  it('shows each series with its unread and downloaded badges', async () => {
    const o = base([libraryItem({ id: 1, title: 'Orbit Garden', unreadCount: 12, downloadedCount: 3 }), libraryItem({ id: 2, title: 'Night Tide', unreadCount: 0, downloadedCount: 0 })]);
    renderWithCore(<Library />, { overrides: o as never });
    const first = (await screen.findByRole('link', { name: /Orbit Garden/ })) as HTMLElement;
    expect(within(first).getByText('12')).toBeInTheDocument();
    expect(within(first).getByLabelText('Downloaded')).toBeInTheDocument();
    const second = screen.getByRole('link', { name: /Night Tide/ });
    expect(within(second).queryByText('0')).toBeNull();
    expect(within(second).queryByLabelText('Downloaded')).toBeNull();
  });

  it('queries with the hide-NSFW setting, a default sort of last read, newest first', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    expect(lastQuery(o.library.list as never)).toEqual({ filters: {}, sort: 'lastRead', direction: 'desc', hideNsfw: true });
  });

  it('shows All first and leaves out hidden categories', async () => {
    const o = base([libraryItem()], { categories: { list: async () => [category({ id: 1, name: 'Reading' }), category({ id: 2, name: 'Private', hidden: true }), category({ id: 3, name: 'Finished', sort: 1 })] } });
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    const group = await screen.findByRole('group', { name: 'Categories' });
    await waitFor(() => expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 1', 'Reading', 'Finished']));
  });

  it('choosing a category queries that category and choosing All clears it', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await userEvent.click(await screen.findByRole('button', { name: 'Reading' }));
    await waitFor(() => expect(lastQuery(o.library.list as never).categoryId).toBe(1));
    expect(screen.getByRole('button', { name: 'Reading' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: /^All/ }));
    await waitFor(() => expect(lastQuery(o.library.list as never).categoryId).toBeUndefined());
  });

  it('a link at the end of the categories opens the category editor', async () => {
    renderWithCore(<Library />, { overrides: base() as never });
    expect(await screen.findByRole('link', { name: 'Edit categories' })).toHaveAttribute('href', '/more/categories');
  });

  it('filter toggles in the sheet update the query and the list', async () => {
    const unread = libraryItem({ id: 2, title: 'Only Unread', unreadCount: 4 });
    const list = vi.fn(async (q: LibraryQuery) => (q.filters.unread ? [unread] : [libraryItem(), unread]));
    renderWithCore(<Library />, { overrides: { ...base(), library: { list } } as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    const dialog = screen.getByRole('dialog', { name: 'Filter and sort' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Unread' }));
    await waitFor(() => expect(lastQuery(list).filters).toEqual({ unread: true }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Orbit Garden/ })).toBeNull());
    expect(screen.getByRole('link', { name: /Only Unread/ })).toBeInTheDocument();
  });

  it('every filter is offered and switching one off removes it from the query', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    const dialog = screen.getByRole('dialog');
    for (const name of ['Downloaded', 'Unread', 'Started', 'Completed']) expect(within(dialog).getByRole('checkbox', { name })).not.toBeChecked();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Started' }));
    await waitFor(() => expect(lastQuery(o.library.list as never).filters).toEqual({ started: true }));
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Started' }));
    await waitFor(() => expect(lastQuery(o.library.list as never).filters).toEqual({}));
  });

  it('the Sort tab changes the sort key and the direction', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Sort' }));
    expect(screen.getByRole('radio', { name: 'Last read' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Alphabetical' }));
    await waitFor(() => expect(lastQuery(o.library.list as never).sort).toBe('alpha'));
    await userEvent.click(screen.getByRole('button', { name: 'Ascending' }));
    await waitFor(() => expect(lastQuery(o.library.list as never).direction).toBe('asc'));
    for (const name of ['Latest chapter', 'Unread count']) expect(screen.getByRole('radio', { name })).toBeInTheDocument();
  });

  it('the Display tab saves the number of columns', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Display' }));
    expect(screen.getByRole('radio', { name: '3 columns' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: '4 columns' }));
    expect(o.settings.set).toHaveBeenCalledWith('libraryGridColumns', 4);
  });

  it('searching passes the text to the query', async () => {
    const o = base();
    renderWithCore(<Library />, { overrides: o as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Search library' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search library' }), 'orb');
    await waitFor(() => expect(lastQuery(o.library.list as never).search).toBe('orb'));
  });

  it('the search box says what it searches', async () => {
    renderWithCore(<Library />, { overrides: base() as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Search library' }));
    expect(screen.getByPlaceholderText('Search library')).toBeInTheDocument();
  });

  it('first run with no sources installed shows the first-run empty state', async () => {
    const o = base([], { sources: { list: async () => [] } });
    renderWithCore(<Library />, { overrides: o as never });
    expect(await screen.findByText('No sources yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a repository' })).toBeInTheDocument();
  });

  it('an empty library with sources installed says so and points to Browse, not a blank screen', async () => {
    renderWithCore(<Library />, { overrides: base([]) as never });
    expect(await screen.findByText('Your library is empty')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse sources' })).toHaveAttribute('href', '/browse');
  });

  it('filters that match nothing say so and can be reset', async () => {
    const list = vi.fn(async (q: LibraryQuery) => (q.filters.completed ? [] : [libraryItem()]));
    renderWithCore(<Library />, { overrides: { ...base(), library: { list } } as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Completed' }));
    await userEvent.keyboard('{Escape}');
    expect(await screen.findByText('No series match')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
  });

  it('a failing library query shows a readable error with Retry', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('db locked')).mockResolvedValue([libraryItem()]);
    renderWithCore(<Library />, { overrides: { ...base(), library: { list } } as never });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
  });

  it('still works when the categories cannot be loaded', async () => {
    renderWithCore(<Library />, { overrides: base([libraryItem()], { categories: { list: async () => Promise.reject(new Error('x')) } }) as never });
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^All/ })).toBeInTheDocument();
  });

  describe('language filter', () => {
    const twoLanguages = () =>
      base([libraryItem()], { sources: { list: async () => [pkgRow()], listSources: async () => [sourceInfo({ id: 1, lang: 'en' }), sourceInfo({ id: 2, lang: 'es' }), sourceInfo({ id: 3, lang: 'en' })] } });
    const openFilter = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Filter and sort' }));
      return screen.getByRole('dialog', { name: 'Filter and sort' });
    };

    it('lists each installed source language once and sends the chosen ones as languages', async () => {
      const o = twoLanguages();
      renderWithCore(<Library />, { overrides: o as never });
      const dialog = await openFilter();
      const group = await within(dialog).findByRole('group', { name: 'Language' });
      expect(within(group).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label') ?? (c as HTMLInputElement).labels?.[0]?.textContent)).toEqual(['English', 'Spanish']);
      await userEvent.click(within(group).getByRole('checkbox', { name: 'Spanish' }));
      await waitFor(() => expect(lastQuery(o.library.list as never).languages).toEqual(['es']));
      await userEvent.click(within(group).getByRole('checkbox', { name: 'English' }));
      await waitFor(() => expect(lastQuery(o.library.list as never).languages).toEqual(['en', 'es']));
      await userEvent.click(within(group).getByRole('checkbox', { name: 'Spanish' }));
      await userEvent.click(within(group).getByRole('checkbox', { name: 'English' }));
      await waitFor(() => expect(lastQuery(o.library.list as never)).not.toHaveProperty('languages'));
    });

    it('is left out when only one language is installed', async () => {
      renderWithCore(<Library />, { overrides: base([libraryItem()], { sources: { list: async () => [pkgRow()], listSources: async () => [sourceInfo({ id: 1, lang: 'en' }), sourceInfo({ id: 2, lang: 'en' })] } }) as never });
      const dialog = await openFilter();
      expect(within(dialog).queryByRole('group', { name: 'Language' })).toBeNull();
    });

    it('a language that no series matches shows No series match, and Reset filters clears it', async () => {
      const o = twoLanguages();
      o.library.list.mockImplementation(async (q: LibraryQuery) => (q.languages?.length ? [] : [libraryItem()]));
      renderWithCore(<Library />, { overrides: o as never });
      const dialog = await openFilter();
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Spanish' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Reset filters' }));
      expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
      expect(lastQuery(o.library.list as never)).not.toHaveProperty('languages');
    });
  });

  it('has no accessibility violations, with the sheet closed and open', async () => {
    const { container } = renderWithCore(<Library />, { overrides: base() as never });
    await screen.findByRole('link', { name: /Orbit Garden/ });
    expect(await run(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    expect(await run(container)).toEqual([]);
  });
});
