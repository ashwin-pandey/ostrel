import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFakeOffline, dl, renderOffline, type FakeOffline } from '../../testing/offline-fakes';
import { chapter, manga } from '../../testing/test-utils';
import { MangaDetail } from '../detail/MangaDetail';

beforeEach(() => undefined);
const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

// 12 chapters, oldest = 1. 1 to 3 are read, 4 is downloaded, 5 is waiting in the queue.
const CHAPTERS = Array.from({ length: 12 }, (_, i) => {
  const n = 12 - i; // newest first, as the source lists them
  return chapter({ id: n, position: i, name: `Chapter ${n}`, number: n, remoteKey: `/c/${n}`, read: n <= 3, downloaded: n === 4 });
});

function open(fake: FakeOffline = createFakeOffline({ items: [dl({ chapterId: 5, state: 'queued', chapterName: 'Chapter 5' })] })) {
  const view = renderOffline(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    fake,
    {
      path: '/manga/1',
      overrides: {
        manga: { get: async () => ({ manga: manga({ id: 1, title: 'Orbit Garden', lastCheckedAt: 1 }), chapters: CHAPTERS }), refresh: async () => undefined, url: async () => null },
        sources: { listSources: async () => [] },
        categories: { list: async () => [] },
      } as never,
    },
  );
  return { fake, ...view };
}
const openSheet = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Download chapters' }));
  return screen.findByRole('dialog', { name: 'Download' });
};
const choose = async (name: RegExp) => userEvent.click(within(await openSheet()).getByRole('button', { name }));

describe('the download options sheet', () => {
  it('opens from the series page and offers the five choices with how many chapters each means', async () => {
    open();
    const dialog = await openSheet();
    const names = within(dialog).getAllByRole('button').map((b) => b.textContent ?? '');
    expect(names.some((t) => /^Next chapter/.test(t))).toBe(true);
    const option = (label: string) => within(dialog).getAllByRole('button').find((b) => b.querySelector('.t')?.textContent === label);
    for (const label of ['Next chapter', 'Next 5 chapters', 'Next 10 chapters', 'All unread', 'All']) expect(option(label), label).toBeDefined();
    expect(option('All unread')).toHaveTextContent('7 chapters');
    expect(option('All')).toHaveTextContent('10 chapters');
    expect(option('Next chapter')).toHaveTextContent('1 chapter');
    expect(dialog).toHaveTextContent('Orbit Garden');
  });

  it('Next chapter enqueues the first unread chapter that is neither downloaded nor queued', async () => {
    const { fake } = open();
    await choose(/^Next chapter/);
    await waitFor(() => expect(fake.downloads.enqueue).toHaveBeenCalledTimes(1));
    expect(fake.downloads.enqueue.mock.calls[0]![0]).toEqual([6]);
  });

  it('Next 5 and Next 10 enqueue exactly those chapters, oldest first, skipping done and queued ones', async () => {
    const a = open();
    await choose(/^Next 5 chapters/);
    await waitFor(() => expect(a.fake.downloads.enqueue).toHaveBeenCalled());
    expect(a.fake.downloads.enqueue.mock.calls[0]![0]).toEqual([6, 7, 8, 9, 10]);
    a.unmount();
    const b = open();
    await choose(/^Next 10 chapters/);
    await waitFor(() => expect(b.fake.downloads.enqueue).toHaveBeenCalled());
    expect(b.fake.downloads.enqueue.mock.calls[0]![0]).toEqual([6, 7, 8, 9, 10, 11, 12]);
  });

  it('All unread leaves out read chapters; All includes them but still skips done and queued', async () => {
    const a = open();
    await choose(/^All unread/);
    await waitFor(() => expect(a.fake.downloads.enqueue).toHaveBeenCalled());
    expect(a.fake.downloads.enqueue.mock.calls[0]![0]).toEqual([6, 7, 8, 9, 10, 11, 12]);
    a.unmount();
    const b = open();
    await choose(/^All(?! unread)/);
    await waitFor(() => expect(b.fake.downloads.enqueue).toHaveBeenCalled());
    expect(b.fake.downloads.enqueue.mock.calls[0]![0]).toEqual([1, 2, 3, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('offers no CBZ export: downloads are saved for reading in the app only', async () => {
    open();
    const dialog = await openSheet();
    expect(dialog.textContent).not.toMatch(/cbz/i);
  });

  it('closes after queueing', async () => {
    open();
    await choose(/^Next chapter/);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Download' })).toBeNull());
  });

  it('shows "about N MB" from the estimate, and nothing when there is no history to estimate from', async () => {
    const a = createFakeOffline();
    a.downloads.estimate.mockResolvedValue({ bytes: 480 * 1024 ** 2 });
    const first = open(a);
    expect((await within(await openSheet()).findAllByText(/about 480 MB/)).length).toBeGreaterThan(0);
    first.unmount();

    const b = createFakeOffline();
    b.downloads.estimate.mockResolvedValue({ bytes: null });
    open(b);
    const dialog = await openSheet();
    await waitFor(() => expect(b.downloads.estimate).toHaveBeenCalled());
    expect(within(dialog).queryByText(/about/)).toBeNull();
  });

  it('a refusal reads as a plain message and keeps the sheet open', async () => {
    const fake = createFakeOffline();
    fake.downloads.enqueue.mockRejectedValue(Object.assign(new Error('https://secret.example.invalid'), { name: 'SourceDisabledError' }));
    open(fake);
    await choose(/^Next chapter/);
    expect(await screen.findByRole('alert')).toHaveTextContent('This source is turned off.');
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    expect(screen.getByRole('dialog', { name: 'Download' })).toBeInTheDocument();
  });

  it('says so when there is nothing left to download', async () => {
    const all = CHAPTERS.map((c) => c.id);
    const fake = createFakeOffline({ items: all.map((id) => dl({ chapterId: id, state: 'queued' })) });
    open(fake);
    const dialog = await openSheet();
    expect(within(dialog).getByText('Everything is already downloaded or queued.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Next/ })).toBeNull();
  });

  it('has no accessibility violations', async () => {
    const view = open();
    await openSheet();
    expect(await a11y(document.body)).toEqual([]);
    view.unmount();
  });
});

describe('downloads on the chapter list', () => {
  it('shows a check for a downloaded chapter, a spinner while one downloads and Queued for one that waits', async () => {
    open(createFakeOffline({ items: [dl({ chapterId: 5, state: 'queued', chapterName: 'Chapter 5' }), dl({ chapterId: 6, state: 'running', pagesDone: 3, pageCount: 10, chapterName: 'Chapter 6' })] }));
    await screen.findByText('12 chapters');
    const row = (name: string) => screen.getByText(name, { selector: '.t' }).closest('li')!;
    await waitFor(() => expect(within(row('Chapter 6')).getByRole('status', { name: 'Downloading' })).toBeInTheDocument());
    expect(within(row('Chapter 5')).getByRole('img', { name: 'Queued for download' })).toBeInTheDocument();
    expect(within(row('Chapter 4')).getByRole('img', { name: 'Downloaded' })).toBeInTheDocument();
  });

  it('the selection bar Download queues the selected chapters', async () => {
    const { fake } = open();
    await screen.findByText('12 chapters');
    await userEvent.click(screen.getByRole('button', { name: 'Select chapters' }));
    const boxes = await screen.findAllByRole('checkbox');
    await userEvent.click(boxes[0]!); // Chapter 12
    await userEvent.click(boxes[1]!); // Chapter 11
    const bar = screen.getByRole('toolbar', { name: 'Chapter actions' });
    const button = within(bar).getByRole('button', { name: 'Download' });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    await waitFor(() => expect(fake.downloads.enqueue).toHaveBeenCalledTimes(1));
    expect([...fake.downloads.enqueue.mock.calls[0]![0]].sort((a, b) => a - b)).toEqual([11, 12]);
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Chapter actions' })).toBeNull()); // selection ends
  });

  it('the selection bar Download is off with nothing selected', async () => {
    open();
    await screen.findByText('12 chapters');
    await userEvent.click(screen.getByRole('button', { name: 'Select chapters' }));
    expect(within(screen.getByRole('toolbar', { name: 'Chapter actions' })).getByRole('button', { name: 'Download' })).toBeDisabled();
  });

  it('a chapter finishing downloading refreshes the list so its check appears', async () => {
    const fake = createFakeOffline({ items: [dl({ chapterId: 6, state: 'running', chapterName: 'Chapter 6' })] });
    open(fake);
    await screen.findByText('12 chapters');
    expect(fake.downloads.subscribe).toHaveBeenCalled();
  });
});
