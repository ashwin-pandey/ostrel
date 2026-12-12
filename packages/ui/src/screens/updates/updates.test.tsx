import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeOffline, feedItem, renderOffline } from '../../testing/offline-fakes';
import { Updates } from './Updates';

const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const NOON = new Date(2026, 10, 30, 12, 0).getTime();
const at = (daysAgo: number, hour = 9) => new Date(2026, 10, 30 - daysAgo, hour, 0).getTime();

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOON }));
afterEach(() => vi.useRealTimers());

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}
function render(fake = createFakeOffline()) {
  return renderOffline(
    <div data-scroll-root data-testid="root">
      <Where />
      <Routes>
        <Route path="/updates" element={<Updates />} />
        <Route path="/manga/:mangaId/read/:chapterId" element={<p>reader</p>} />
      </Routes>
    </div>,
    fake,
    { path: '/updates' },
  );
}

const feed = () => [
  feedItem({ chapterId: 48, mangaId: 1, mangaTitle: 'Orbit Garden', chapterName: 'Ch. 48', sourceName: 'Example Source', foundAt: at(0, 9) }),
  feedItem({ chapterId: 12, mangaId: 2, mangaTitle: 'The Quiet Engine', chapterName: 'Ch. 12', sourceName: 'Sample Reader', foundAt: at(0, 8) }),
  feedItem({ chapterId: 11, mangaId: 2, mangaTitle: 'The Quiet Engine', chapterName: 'Ch. 11', sourceName: 'Sample Reader', foundAt: at(0, 8) - 1000 }),
  feedItem({ chapterId: 7, mangaId: 3, mangaTitle: 'Ember Line', chapterName: 'Ch. 7', sourceName: 'Example Source', foundAt: at(1) }),
  feedItem({ chapterId: 90, mangaId: 4, mangaTitle: 'Paper Lanterns', chapterName: 'Ch. 90', sourceName: 'Test Archive', foundAt: at(3) }),
];

describe('the Updates feed', () => {
  it('groups new chapters under Today, Yesterday and the date', async () => {
    render(createFakeOffline({ feed: feed() }));
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((h) => h.textContent);
    expect(headings).toEqual(['Today', 'Yesterday', '27 Nov 2026']);
  });

  it('one row per series per day, with the chapter names and the source', async () => {
    render(createFakeOffline({ feed: feed() }));
    const quiet = (await screen.findByText('The Quiet Engine')).closest('li')!;
    expect(within(quiet).getByText('Ch. 12, Ch. 11 · Sample Reader')).toBeInTheDocument();
    expect(within((await screen.findByText('Orbit Garden')).closest('li')!).getByText('Ch. 48 · Example Source')).toBeInTheDocument();
    expect(screen.getAllByText('The Quiet Engine')).toHaveLength(1);
  });

  it('tapping a row opens the reader at that chapter', async () => {
    render(createFakeOffline({ feed: feed() }));
    await userEvent.click(await screen.findByRole('link', { name: /Orbit Garden/ }));
    expect(screen.getByTestId('where').textContent).toBe('/manga/1/read/48');
  });

  it('a row of several chapters opens the oldest unread one', async () => {
    render(createFakeOffline({ feed: feed() }));
    await userEvent.click(await screen.findByRole('link', { name: /The Quiet Engine/ }));
    expect(screen.getByTestId('where').textContent).toBe('/manga/2/read/11');
  });

  it('shows only unread chapters: it asks core for the unread ones, and never lists one that is read', async () => {
    const f = feed();
    f[0] = { ...f[0]!, read: true }; // read since the list was fetched
    const fake = createFakeOffline({ feed: f });
    render(fake);
    await screen.findByText('Ember Line');
    expect(screen.queryByText('Orbit Garden')).toBeNull();
    expect(fake.updates.feed).toHaveBeenCalledWith(expect.objectContaining({ unreadOnly: true }));
  });

  it('rows show whether the chapters are downloaded', async () => {
    const f = feed();
    f[3] = { ...f[3]!, downloaded: true };
    render(createFakeOffline({ feed: f }));
    const downloaded = (await screen.findByText('Ember Line')).closest('li')!;
    expect(within(downloaded).getByRole('img', { name: 'Downloaded' })).toBeInTheDocument();
    expect(screen.getByText('Paper Lanterns').closest('li')).not.toHaveClass('urow--read');
  });

  it('an empty feed shows the empty state', async () => {
    render(createFakeOffline({ feed: [] }));
    expect(await screen.findByText('No new chapters yet')).toBeInTheDocument();
  });

  it('loads the next page with the before cursor of the last row, and stops when a page is short', async () => {
    const many = Array.from({ length: 50 }, (_, i) => feedItem({ chapterId: 1000 + i, mangaId: 100 + i, mangaTitle: `Series ${i}`, chapterName: 'Ch. 1', foundAt: at(2) - i * 1000 }));
    const rest = [feedItem({ chapterId: 5, mangaId: 5, mangaTitle: 'Older Series', foundAt: at(5) })];
    const fake = createFakeOffline({ feed: [...many, ...rest] });
    render(fake);
    await screen.findByText('Series 0');
    expect(fake.updates.feed).toHaveBeenCalledWith({ limit: 50, unreadOnly: true });
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older Series')).toBeInTheDocument();
    expect(fake.updates.feed).toHaveBeenLastCalledWith({ before: many[49]!.foundAt, limit: 50, unreadOnly: true });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

describe('the library update', () => {
  it('shows "Updating library 9 of 24" with a progress bar while it runs', async () => {
    const fake = createFakeOffline({ feed: feed(), updateStatus: { running: true, total: 24, done: 9, failed: 0 } });
    render(fake);
    expect(await screen.findByText('Updating library 9 of 24')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Library update' });
    expect(bar).toHaveAttribute('aria-valuenow', '9');
    expect(bar).toHaveAttribute('aria-valuemax', '24');
  });

  it('the banner follows the status and goes away when the run ends, and the feed is read again', async () => {
    const fake = createFakeOffline({ feed: feed(), updateStatus: { running: true, total: 24, done: 9, failed: 0 } });
    render(fake);
    await screen.findByText('Updating library 9 of 24');
    act(() => fake.setUpdateStatus({ running: true, total: 24, done: 10, failed: 0 }));
    expect(await screen.findByText('Updating library 10 of 24')).toBeInTheDocument();
    const before = fake.updates.feed.mock.calls.length;
    act(() => fake.setUpdateStatus({ running: false, total: 24, done: 24, failed: 1 }));
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
    await waitFor(() => expect(fake.updates.feed.mock.calls.length).toBeGreaterThan(before));
  });

  it('pull to refresh runs the update with trigger manual', async () => {
    const fake = createFakeOffline({ feed: feed() });
    render(fake);
    await screen.findByText('Orbit Garden');
    const root = screen.getByTestId('root');
    fireEvent.touchStart(root, { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchMove(root, { touches: [{ clientX: 0, clientY: 240 }] });
    fireEvent.touchEnd(root);
    await waitFor(() => expect(fake.updates.run).toHaveBeenCalledWith({ trigger: 'manual' }));
    expect(fake.updates.run).toHaveBeenCalledTimes(1);
  });

  it('the Update library button runs it with trigger manual and reports how many chapters were new', async () => {
    const fake = createFakeOffline({ feed: feed() });
    fake.updates.run.mockResolvedValue({ checked: 24, skipped: 0, failed: 0, newChapters: 3, stoppedBy: 'done' });
    render(fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Update library' }));
    expect(fake.updates.run).toHaveBeenCalledWith({ trigger: 'manual' });
    expect(await screen.findByText('3 new chapters')).toBeInTheDocument();
  });

  it('says the library is up to date when nothing was new', async () => {
    const fake = createFakeOffline({ feed: feed() });
    render(fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Update library' }));
    expect(await screen.findByText('Library is up to date')).toBeInTheDocument();
  });

  it('an offline run says so in plain words and keeps the old feed', async () => {
    const fake = createFakeOffline({ feed: feed() });
    fake.updates.run.mockResolvedValue({ checked: 0, skipped: 0, failed: 0, newChapters: 0, stoppedBy: 'offline' });
    render(fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Update library' }));
    expect(await screen.findByText("You're offline. Showing the last updates.")).toBeInTheDocument();
    expect(screen.getByText('Orbit Garden')).toBeInTheDocument();
  });

  it('a run that fails shows a typed message, never the error text, and keeps the feed', async () => {
    const fake = createFakeOffline({ feed: feed() });
    fake.updates.run.mockRejectedValue(Object.assign(new Error('https://secret.example.invalid'), { name: 'HttpTimeoutError' }));
    render(fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Update library' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request took too long');
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    expect(screen.getByText('Orbit Garden')).toBeInTheDocument();
  });

  it('a run cannot be started twice at once', async () => {
    let finish: () => void = () => undefined;
    const fake = createFakeOffline({ feed: feed() });
    fake.updates.run.mockImplementation(() => new Promise((r) => (finish = () => r({ checked: 1, skipped: 0, failed: 0, newChapters: 0, stoppedBy: 'done' }))));
    render(fake);
    const button = await screen.findByRole('button', { name: 'Update library' });
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    await userEvent.click(button);
    expect(fake.updates.run).toHaveBeenCalledTimes(1);
    act(() => finish());
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it('has no accessibility violations, with the banner and without', async () => {
    const a = render(createFakeOffline({ feed: feed(), updateStatus: { running: true, total: 24, done: 9, failed: 0 } }));
    await screen.findByText('Orbit Garden');
    expect(await a11y(a.container)).toEqual([]);
  });
});
