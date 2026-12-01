import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { Chapter, Manga } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import type { Platform } from '../../platform/Platform';
import { describe, expect, it, vi } from 'vitest';
import { category, chapter, manga, manyChapters, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { MangaDetail } from './MangaDetail';

const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

type Opts = { manga?: Partial<Manga>; chapters?: Chapter[]; extra?: Record<string, unknown>; platform?: Partial<Platform> };

const setup = (o: Opts = {}) => {
  let chapters = o.chapters ?? [chapter({ id: 3, name: 'Chapter 3', number: 3, position: 0 }), chapter({ id: 2, name: 'Chapter 2', number: 2, position: 1 }), chapter({ id: 1, name: 'Chapter 1', number: 1, position: 2 })];
  const m = manga({ id: 1, title: 'Orbit Garden', author: 'Mara Linde', artist: 'Ines Voss', status: 'ongoing', description: 'A rooftop garden drifts into low orbit.', genres: ['Drama', 'Sci-fi'], ...o.manga });
  const mangaSvc = {
    get: vi.fn(async () => ({ manga: m, chapters })),
    refresh: vi.fn(async () => ({ manga: m, chapters, newCount: 0 })),
    url: vi.fn(async () => 'https://example.invalid/series/1'),
    setReadingMode: vi.fn(async () => undefined),
  };
  const chaptersSvc = {
    setRead: vi.fn(async (ids: number[], read: boolean) => {
      chapters = chapters.map((c) => (ids.includes(c.id) ? { ...c, read, lastPageRead: read ? c.lastPageRead : 0 } : c));
    }),
    setBookmark: vi.fn(async (ids: number[], bookmark: boolean) => {
      chapters = chapters.map((c) => (ids.includes(c.id) ? { ...c, bookmark } : c));
    }),
    url: vi.fn(async () => null),
  };
  const library = { setInLibrary: vi.fn(async () => undefined), categoryIdsOf: vi.fn(async () => [5]), setCategories: vi.fn(async () => undefined) };
  const overrides = {
    manga: mangaSvc,
    chapters: chaptersSvc,
    library,
    categories: { list: async () => [] },
    sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source', lang: 'en' })] },
    ...o.extra,
  };
  const view = renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    { overrides: overrides as never, path: '/manga/1', ...(o.platform ? { platform: o.platform } : {}) },
  );
  return { ...view, mangaSvc, chaptersSvc, library };
};

describe('MangaDetail', () => {
  it('shows title, authors, a status chip and a source chip', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 2, name: 'Orbit Garden' })).toBeInTheDocument();
    expect(screen.getByText('Mara Linde · Ines Voss')).toBeInTheDocument();
    expect(screen.getByText('Ongoing')).toBeInTheDocument();
    expect(await screen.findByText('Example Source · EN')).toBeInTheDocument();
    expect(screen.getByText('Drama')).toBeInTheDocument();
    expect(screen.getByText('3 chapters')).toBeInTheDocument();
  });

  it('shows the same author once when author and artist match', async () => {
    setup({ manga: { author: 'Mara Linde', artist: 'Mara Linde' } });
    expect(await screen.findByText('Mara Linde')).toBeInTheDocument();
  });

  it('the resume button targets the first unread chapter, oldest first', async () => {
    setup({ chapters: [chapter({ id: 3, name: 'Chapter 3', position: 0 }), chapter({ id: 2, name: 'Chapter 2', position: 1 }), chapter({ id: 1, name: 'Chapter 1', position: 2, read: true })] });
    const link = await screen.findByRole('link', { name: /Resume Chapter 2/ });
    expect(link).toHaveAttribute('href', '/manga/1/read/2');
  });

  it('the resume button targets the chapter with saved progress before any unread one', async () => {
    setup({ chapters: [chapter({ id: 3, name: 'Chapter 3', position: 0 }), chapter({ id: 2, name: 'Chapter 2', position: 1, lastPageRead: 11 }), chapter({ id: 1, name: 'Chapter 1', position: 2, read: true })] });
    expect(await screen.findByRole('link', { name: /Resume Chapter 2/ })).toHaveAttribute('href', '/manga/1/read/2');
  });

  it('says Start reading when nothing has been read and hides the button when everything is read', async () => {
    const { unmount } = setup();
    expect(await screen.findByRole('link', { name: /Start reading Chapter 1/ })).toHaveAttribute('href', '/manga/1/read/1');
    unmount();
    setup({ chapters: [chapter({ id: 1, read: true })] });
    await screen.findByText('1 chapter');
    expect(screen.queryByRole('link', { name: /Resume|Start reading/ })).toBeNull();
  });

  it('dims a read chapter and shows the saved page of one in progress', async () => {
    setup({ chapters: [chapter({ id: 3, name: 'Chapter 3', position: 0, lastPageRead: 11 }), chapter({ id: 1, name: 'Chapter 1', position: 1, read: true })] });
    await screen.findByText('2 chapters');
    const [inProgress, read] = Array.from(document.querySelectorAll<HTMLElement>('li.crow')) as [HTMLElement, HTMLElement];
    expect(within(inProgress).getByText(/page 12/)).toBeInTheDocument();
    expect(inProgress).not.toHaveClass('crow--read');
    expect(read).toHaveClass('crow--read');
  });

  it('a chapter row links to the reader', async () => {
    setup();
    expect(await screen.findByRole('link', { name: /Chapter 2/ })).toHaveAttribute('href', '/manga/1/read/2');
  });

  it('long-press enters selection mode and the action bar offers Mark read, Mark previous as read, Unread, Download and Bookmark', async () => {
    vi.useFakeTimers();
    try {
      setup();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const row = screen.getByRole('link', { name: /Chapter 2/ }).closest('li') as HTMLElement;
      fireEvent.pointerDown(row, { pointerType: 'touch' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(screen.getByText('1 selected')).toBeInTheDocument();
      const bar = screen.getByRole('toolbar', { name: 'Chapter actions' });
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Mark read', 'Mark previous as read', 'Unread', 'Download', 'Bookmark']);
      expect(within(bar).getByRole('button', { name: 'Download' })).toBeEnabled(); // one chapter is selected
    } finally {
      vi.useRealTimers();
    }
  });

  it('a short tap on a row opens it and does not select', async () => {
    setup();
    const row = (await screen.findByRole('link', { name: /Chapter 2/ })).closest('li') as HTMLElement;
    fireEvent.pointerDown(row, { pointerType: 'touch' });
    fireEvent.pointerUp(row, { pointerType: 'touch' });
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it('the Select button is a keyboard way into selection mode', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
    expect(screen.getByText('0 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 2/ }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('toolbar', { name: 'Chapter actions' })).toBeNull();
  });

  it('marks three selected chapters read in one call and leaves selection mode', async () => {
    const { chaptersSvc } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
    await userEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    await waitFor(() => expect(chaptersSvc.setRead).toHaveBeenCalledTimes(1));
    expect([...(chaptersSvc.setRead.mock.calls[0]![0] as number[])].sort()).toEqual([1, 2, 3]);
    expect(chaptersSvc.setRead.mock.calls[0]![1]).toBe(true);
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Chapter actions' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('link', { name: /Chapter 1/ }).closest('li')).toHaveClass('crow--read'));
  });

  it('Unread and Bookmark call core with the selected chapters', async () => {
    const { chaptersSvc } = setup({ chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0, read: true }), chapter({ id: 1, name: 'Chapter 1', position: 1 })] });
    await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 2/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Unread' }));
    await waitFor(() => expect(chaptersSvc.setRead).toHaveBeenCalledWith([2], false));
    await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 1/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Bookmark' }));
    await waitFor(() => expect(chaptersSvc.setBookmark).toHaveBeenCalledWith([1], true));
  });

  it('a failed refresh shows an error banner and keeps the old chapter list', async () => {
    const { mangaSvc } = setup();
    mangaSvc.refresh.mockRejectedValueOnce(Object.assign(new Error('boom https://leak.invalid'), { name: 'SourceError' }));
    await screen.findByRole('link', { name: /Chapter 3/ });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could not refresh/);
    expect(alert.textContent).not.toMatch(/leak\.invalid/);
    expect(screen.getAllByRole('link', { name: /Chapter \d/ })).toHaveLength(4); // 3 rows and the resume button
  });

  it('a successful refresh updates the list and says how many chapters are new', async () => {
    const { mangaSvc } = setup();
    mangaSvc.refresh.mockResolvedValueOnce({ manga: manga({ id: 1, title: 'Orbit Garden' }), chapters: [chapter({ id: 4, name: 'Chapter 4', position: 0 }), chapter({ id: 3, name: 'Chapter 3', position: 1 })], newCount: 1 });
    await screen.findByRole('link', { name: /Chapter 3/ });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('link', { name: /^Chapter 4/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 new chapter');
  });

  it('adding to the library with no categories adds it straight away', async () => {
    const { library } = setup({ manga: { inLibrary: false } });
    await userEvent.click(await screen.findByRole('button', { name: 'Add to library' }));
    await waitFor(() => expect(library.setInLibrary).toHaveBeenCalledWith(1, true, undefined));
  });

  it('adding to the library opens the category picker when categories exist', async () => {
    const { library } = setup({ manga: { inLibrary: false }, extra: { categories: { list: async () => [category({ id: 5, name: 'Reading' }), category({ id: 6, name: 'Hidden one', hidden: true })] } } });
    await userEvent.click(await screen.findByRole('button', { name: 'Add to library' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add to library' });
    expect(library.setInLibrary).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Reading' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(library.setInLibrary).toHaveBeenCalledWith(1, true, [5]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('removing from the library asks for no category and calls setInLibrary false', async () => {
    const { library } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'In library' }));
    await waitFor(() => expect(library.setInLibrary).toHaveBeenCalledWith(1, false, undefined));
  });

  it('the globe button opens the source page through the platform', async () => {
    const openUrl = vi.fn(async () => undefined);
    setup({ platform: { openUrl } });
    await userEvent.click(await screen.findByRole('button', { name: 'Open in browser' }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://example.invalid/series/1'));
  });

  it('does not open an address that is not https, and says so', async () => {
    const openUrl = vi.fn(async () => undefined);
    const { mangaSvc } = setup({ platform: { openUrl } });
    mangaSvc.url.mockResolvedValue('javascript:alert(1)');
    await userEvent.click(await screen.findByRole('button', { name: 'Open in browser' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no web page');
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('a list of 1000 chapters renders only a windowed subset of rows', async () => {
    setup({ chapters: manyChapters(1000) });
    await screen.findByText('1000 chapters');
    const rows = document.querySelectorAll('li.crow');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(100);
  });

  it('a series that fails to load shows a retryable error, not a blank screen', async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue({ manga: manga(), chapters: [] });
    renderWithCore(
      <Routes>
        <Route path="/manga/:mangaId" element={<MangaDetail />} />
      </Routes>,
      { overrides: { manga: { get, url: async () => null }, categories: { list: async () => [] }, sources: { listSources: async () => [] } } as never, path: '/manga/1' },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Orbit Garden' })).toBeInTheDocument();
  });

  it('has no axe violations, normal and in selection mode', async () => {
    const { container } = setup();
    await screen.findByRole('heading', { level: 2, name: 'Orbit Garden' });
    expect(await run(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Select chapters' }));
    expect(await run(container)).toEqual([]);
  });

  it('shows the poster of the series in its header, not just its first letter', async () => {
    const load = vi.fn().mockResolvedValue({ path: 'covers/a.jpg', mime: 'image/jpeg', size: 1 });
    const { container } = setup({ manga: { coverUrl: 'https://img.example.invalid/c.jpg', sourceId: 70 }, extra: { images: { load } }, platform: { fileUrl: (p: string) => `app://${p}` } });
    await screen.findByText('Orbit Garden');
    await waitFor(() => expect(container.querySelector('.detail__head .cv img')).toHaveAttribute('src', 'app://covers/a.jpg'));
  });

  describe('categories of a series that is already in the library', () => {
    const cats = [category({ id: 5, name: 'Reading' }), category({ id: 6, name: 'Plan to read' }), category({ id: 7, name: 'Private', hidden: true })];

    it('a Categories button opens the picker with the current categories ticked, and saves the new choice', async () => {
      const { library } = setup({ extra: { categories: { list: async () => cats } } });
      await userEvent.click(await screen.findByRole('button', { name: 'Categories' }));
      const dialog = await screen.findByRole('dialog', { name: 'Categories' });
      await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Reading' })).toBeChecked());
      expect(within(dialog).getByRole('checkbox', { name: 'Plan to read' })).not.toBeChecked();
      expect(within(dialog).getByRole('checkbox', { name: 'Private' })).toBeInTheDocument(); // hidden ones can still be chosen
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Plan to read' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(library.setCategories).toHaveBeenCalledWith(1, [5, 6]));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('unticking everything saves an empty list, so the series stays under All only', async () => {
      const { library } = setup({ extra: { categories: { list: async () => cats } } });
      await userEvent.click(await screen.findByRole('button', { name: 'Categories' }));
      const dialog = await screen.findByRole('dialog', { name: 'Categories' });
      await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Reading' })).toBeChecked());
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Reading' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(library.setCategories).toHaveBeenCalledWith(1, []));
    });

    it('a new category can be created right in the picker, and is ticked', async () => {
      const create = vi.fn(async (name: string) => category({ id: 9, name }));
      const { library } = setup({ extra: { categories: { list: async () => cats, create } } });
      await userEvent.click(await screen.findByRole('button', { name: 'Categories' }));
      const dialog = await screen.findByRole('dialog', { name: 'Categories' });
      await userEvent.type(within(dialog).getByLabelText('New category'), 'Finished');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(create).toHaveBeenCalledWith('Finished'));
      await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Finished' })).toBeChecked());
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(library.setCategories).toHaveBeenCalledWith(1, [5, 9]));
    });

    it('with no categories yet the picker says so and still lets one be created', async () => {
      setup({ extra: { categories: { list: async () => [], create: async (name: string) => category({ id: 4, name }) } } });
      await userEvent.click(await screen.findByRole('button', { name: 'Categories' }));
      const dialog = await screen.findByRole('dialog', { name: 'Categories' });
      expect(within(dialog).getByText(/no categories yet/i)).toBeInTheDocument();
      expect(within(dialog).getByLabelText('New category')).toBeInTheDocument();
    });

    it('a series that is not in the library has no Categories button (adding it offers the picker instead)', async () => {
      setup({ manga: { inLibrary: false } });
      await screen.findByRole('button', { name: 'Add to library' });
      expect(screen.queryByRole('button', { name: 'Categories' })).toBeNull();
    });
  });

  describe('marking chapters read in bulk', () => {
    it('Mark all as read marks every unread chapter of the series read in one call', async () => {
      const { chaptersSvc } = setup();
      await userEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
      await waitFor(() => expect(chaptersSvc.setRead).toHaveBeenCalledTimes(1));
      expect([...(chaptersSvc.setRead.mock.calls[0]![0] as number[])].sort()).toEqual([1, 2, 3]);
      expect(chaptersSvc.setRead.mock.calls[0]![1]).toBe(true);
    });

    it('there is nothing to mark when every chapter is already read, so no button', async () => {
      setup({ chapters: [chapter({ id: 2, name: 'Chapter 2', position: 0, read: true }), chapter({ id: 1, name: 'Chapter 1', position: 1, read: true })] });
      await screen.findByText('2 chapters');
      expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
    });

    it('with one chapter selected, Mark previous as read marks the older chapters (not that one)', async () => {
      const { chaptersSvc } = setup();
      await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
      await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 2/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Mark previous as read' }));
      await waitFor(() => expect(chaptersSvc.setRead).toHaveBeenCalledWith([1], true));
    });

    it('the oldest chapter has nothing before it, and two selected chapters give no "previous"', async () => {
      setup();
      await userEvent.click(await screen.findByRole('button', { name: 'Select chapters' }));
      await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 1/ }));
      expect(screen.getByRole('button', { name: 'Mark previous as read' })).toBeDisabled();
      await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 2/ }));
      expect(screen.queryByRole('button', { name: 'Mark previous as read' })).toBeNull();
    });
  });
});
