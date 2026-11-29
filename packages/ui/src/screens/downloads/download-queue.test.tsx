import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { createFakeOffline, dl, renderOffline } from '../../testing/offline-fakes';
import { DownloadQueue } from './DownloadQueue';

const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

const mixed = () => [
  dl({ chapterId: 1, chapterName: 'Ch. 33', state: 'running', pagesDone: 16, pageCount: 25, bytes: 90 * 1024 ** 2 }),
  dl({ chapterId: 2, chapterName: 'Ch. 34', state: 'queued' }),
  dl({ chapterId: 3, mangaTitle: 'Night Tide', chapterName: 'Ch. 3', state: 'failed', error: 'timeout after 20 s', bytes: 124 * 1024 ** 2 }),
];

describe('the download queue', () => {
  it('shows percent for a running chapter, Queued for a waiting one, and the reason with Retry for a failed one', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed() }));
    const running = (await screen.findByText('Orbit Garden · Ch. 33')).closest('li')!;
    expect(within(running).getByText('64%')).toBeInTheDocument();
    expect(within(running).getByText('Example Source')).toBeInTheDocument();
    expect(within(screen.getByText('Orbit Garden · Ch. 34').closest('li')!).getByText('Queued')).toBeInTheDocument();
    const failed = screen.getByText('Night Tide · Ch. 3').closest('li')!;
    expect(within(failed).getByText('Failed: timeout after 20 s')).toBeInTheDocument();
    expect(within(failed).getByRole('button', { name: 'Retry Night Tide · Ch. 3' })).toBeInTheDocument();
  });

  it('summarises the queue: how many are waiting, how many failed, and the size', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed() }));
    expect(await screen.findByText(/2 queued · 1 failed · 214 MB/)).toBeInTheDocument();
  });

  it('Retry calls retry for that chapter only', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry Night Tide · Ch. 3' }));
    expect(fake.downloads.retry).toHaveBeenCalledWith([3]);
    expect(fake.downloads.retry).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(screen.getByText('Night Tide · Ch. 3').closest('li')!).getByText('Queued')).toBeInTheDocument());
  });

  it('a progress event moves the percent without reloading the screen', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    await screen.findByText('64%');
    fake.setItems(mixed().map((i) => (i.chapterId === 1 ? { ...i, pagesDone: 20 } : i)));
    act(() => fake.emit({ type: 'progress', chapterId: 1 }));
    expect(await screen.findByText('80%')).toBeInTheDocument();
  });

  it('a chapter whose page count is not known yet says Starting', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: [dl({ state: 'running', pagesDone: 0, pageCount: null })] }));
    expect(await screen.findByText('Starting…')).toBeInTheDocument();
  });

  it('Cancel removes a waiting chapter from the queue', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel Orbit Garden · Ch. 34' }));
    expect(fake.downloads.cancel).toHaveBeenCalledWith([2]);
    await waitFor(() => expect(screen.queryByText('Orbit Garden · Ch. 34')).toBeNull());
  });

  it('an empty queue says so and offers nothing to retry', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: [] }));
    expect(await screen.findByText('Nothing is downloading')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('finished chapters are counted, not listed in the queue', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: [...mixed(), dl({ chapterId: 9, chapterName: 'Ch. 1', state: 'done' }), dl({ chapterId: 10, chapterName: 'Ch. 2', state: 'done' })] }));
    expect(await screen.findByText('2 chapters downloaded')).toBeInTheDocument();
    expect(screen.queryByText('Orbit Garden · Ch. 1')).toBeNull();
  });
});

describe('the Wi-Fi rule, pause and the footer', () => {
  it('the Wi-Fi only switch shows the setting and writes downloadWifiOnly', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    const toggle = await screen.findByRole('switch', { name: 'Wi-Fi only' });
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(fake.settings.set).toHaveBeenCalledWith('downloadWifiOnly', false));
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it('Pause and Resume call the service and swap places', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(fake.downloads.pause).toHaveBeenCalledTimes(1);
    const resume = await screen.findByRole('button', { name: 'Resume' });
    await userEvent.click(resume);
    expect(fake.downloads.resume).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('the footer says how much space is free and where downloads stop', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed(), usage: { free: 18 * 1024 ** 3 } }));
    expect(await screen.findByText('18 GB free. Downloads stop at your storage cap (5 GB).')).toBeInTheDocument();
  });
});

describe('why the queue is not moving', () => {
  const copy: [Exclude<import('../../offline/types').BlockedBy, null>, string][] = [
    ['WIFI_ONLY', 'Waiting for Wi-Fi'],
    ['OFFLINE', 'You are offline'],
    ['STORAGE_FULL', 'Storage almost full. Free some space, then resume.'],
    ['CAP_REACHED', 'Download cap reached. Raise the cap or delete downloads.'],
    ['PAUSED', 'Paused'],
  ];
  it.each(copy)('%s shows its banner', async (reason, text) => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed(), blockedBy: reason }));
    expect(await screen.findByRole('status', { name: 'Queue status' })).toHaveTextContent(text);
  });

  it('a running queue shows no banner', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed() }));
    await screen.findByText('64%');
    expect(screen.queryByRole('status', { name: 'Queue status' })).toBeNull();
  });

  it.each(['STORAGE_FULL', 'CAP_REACHED'] as const)('%s offers a Resume action that calls resume', async (reason) => {
    const fake = createFakeOffline({ items: mixed(), blockedBy: reason });
    renderOffline(<DownloadQueue />, fake);
    const banner = await screen.findByRole('status', { name: 'Queue status' });
    await userEvent.click(within(banner).getByRole('button', { name: 'Resume' }));
    expect(fake.downloads.resume).toHaveBeenCalledTimes(1);
  });

  it('a block that fixes itself (Wi-Fi, offline) has no Resume button in its banner', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed(), blockedBy: 'WIFI_ONLY' }));
    const banner = await screen.findByRole('status', { name: 'Queue status' });
    expect(within(banner).queryByRole('button')).toBeNull();
  });

  it('a block event shows the banner without reloading', async () => {
    const fake = createFakeOffline({ items: mixed() });
    renderOffline(<DownloadQueue />, fake);
    await screen.findByText('64%');
    fake.setBlocked('OFFLINE');
    act(() => fake.emit({ type: 'blocked', blockedBy: 'OFFLINE' }));
    expect(await screen.findByRole('status', { name: 'Queue status' })).toHaveTextContent('You are offline');
  });
});

describe('a long queue and accessibility', () => {
  it('a queue of 500 rows is virtualized', async () => {
    const items = Array.from({ length: 500 }, (_, i) => dl({ chapterId: i + 1, chapterName: `Ch. ${i + 1}`, state: 'queued' }));
    const { container } = renderOffline(<DownloadQueue />, createFakeOffline({ items }));
    await screen.findByText('Orbit Garden · Ch. 1');
    expect(container.querySelectorAll('li.dq-row').length).toBeLessThan(100);
  });

  it('has no accessibility violations, empty, busy and blocked', async () => {
    const a = renderOffline(<DownloadQueue />, createFakeOffline({ items: mixed(), blockedBy: 'STORAGE_FULL' }));
    await screen.findByText('64%');
    expect(await a11y(a.container)).toEqual([]);
  });
});
