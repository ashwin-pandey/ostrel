import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { createFakeOffline, renderOffline } from '../../testing/offline-fakes';
import { DataAndStorage } from './DataAndStorage';

const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
const GB = 1024 ** 3;
const MB = 1024 ** 2;

describe('Data and storage', () => {
  it('shows the total used and a stacked bar with downloads, image cache and database', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    expect(await screen.findByText('1.5 GB used')).toBeInTheDocument();
    const bar = screen.getByRole('img', { name: /Storage used by Ostrel/ });
    const segments = Array.from(bar.querySelectorAll('[data-segment]'));
    expect(segments.map((s) => s.getAttribute('data-segment'))).toEqual(['downloads', 'imageCache', 'database']);
    const widths = segments.map((s) => parseFloat((s as HTMLElement).style.width));
    expect(widths[0]!).toBeGreaterThan(widths[1]!);
    expect(widths[1]!).toBeGreaterThan(widths[2]!);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 0);
    expect(screen.getByText('Downloads 1.2 GB')).toBeInTheDocument();
    expect(screen.getByText('Image cache 320 MB')).toBeInTheDocument();
    expect(screen.getByText('Database 12 MB')).toBeInTheDocument();
  });

  it('shows the free space', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline({ usage: { free: 18 * GB } }));
    expect(await screen.findByText('18 GB free')).toBeInTheDocument();
  });

  it('an empty app shows a zero bar instead of dividing by nothing', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline({ usage: { downloads: 0, imageCache: 0, database: 0 } }));
    expect(await screen.findByText('0 MB used')).toBeInTheDocument();
    const bar = screen.getByRole('img', { name: /Storage used by Ostrel/ });
    expect(Array.from(bar.querySelectorAll('[data-segment]')).every((s) => parseFloat((s as HTMLElement).style.width) === 0)).toBe(true);
  });

  it('a failure to read usage says so and offers Retry', async () => {
    const fake = createFakeOffline();
    fake.storage.usage.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'SomethingElse' }));
    renderOffline(<DataAndStorage />, fake);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await userEvent.click(retry);
    expect(await screen.findByText('1.5 GB used')).toBeInTheDocument();
  });
});

describe('the caps', () => {
  const radios = (group: HTMLElement) => within(group).getAllByRole('radio');

  it('the download cap is a labelled group that shows the current value and offers 1, 2, 5, 10 and 20 GB', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    const group = await screen.findByRole('radiogroup', { name: 'Download cap' });
    await waitFor(() => expect(within(group).getByRole('radio', { name: '5 GB' })).toBeChecked());
    expect(radios(group).map((r) => r.textContent)).toEqual(['1 GB', '2 GB', '5 GB', '10 GB', '20 GB']);
    const section = group.closest('section')!;
    expect(within(section).getByText('5 GB', { selector: '.cap__value' })).toBeInTheDocument();
  });

  it('choosing a download cap writes downloadCapBytes and the shown value follows', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    const group = await screen.findByRole('radiogroup', { name: 'Download cap' });
    await userEvent.click(within(group).getByRole('radio', { name: '10 GB' }));
    await waitFor(() => expect(fake.settings.set).toHaveBeenCalledWith('downloadCapBytes', 10 * GB));
    await waitFor(() => expect(within(group.closest('section')!).getByText('10 GB', { selector: '.cap__value' })).toBeInTheDocument());
    expect(within(group).getByRole('radio', { name: '10 GB' })).toBeChecked();
  });

  it('the image cache cap offers 100, 250, 500 and 1000 MB and writes imageCacheCapBytes', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    const group = await screen.findByRole('radiogroup', { name: 'Image cache cap' });
    await waitFor(() => expect(within(group).getByRole('radio', { name: '500 MB' })).toBeChecked());
    expect(radios(group).map((r) => r.textContent)).toEqual(['100 MB', '250 MB', '500 MB', '1000 MB']);
    await userEvent.click(within(group).getByRole('radio', { name: '250 MB' }));
    await waitFor(() => expect(fake.settings.set).toHaveBeenCalledWith('imageCacheCapBytes', 250 * MB));
  });

  it('a stored cap that is not on the list is still shown and selected, not silently replaced', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline({ settings: { downloadCapBytes: 3 * GB } }));
    const group = await screen.findByRole('radiogroup', { name: 'Download cap' });
    await waitFor(() => expect(within(group).getByRole('radio', { name: '3 GB' })).toBeChecked());
    expect(radios(group).map((r) => r.textContent)).toEqual(['1 GB', '2 GB', '3 GB', '5 GB', '10 GB', '20 GB']);
  });

  it('says what each cap does, in a line under it', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    expect(await screen.findByText(/Downloads pause when they reach this size/)).toBeInTheDocument();
    expect(screen.getByText(/Older images are removed to stay under this size/)).toBeInTheDocument();
  });

  it('the delete-read switch shows the setting and writes deleteReadDownloads', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    const toggle = await screen.findByRole('switch', { name: 'Delete read chapters' });
    await waitFor(() => expect(toggle).not.toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(fake.settings.set).toHaveBeenCalledWith('deleteReadDownloads', true));
    await waitFor(() => expect(toggle).toBeChecked());
  });
});

describe('clearing', () => {
  it('Clear image cache asks first, and Cancel clears nothing', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Clear image cache' }));
    const dialog = await screen.findByRole('dialog', { name: /Clear the image cache\?/ });
    expect(dialog).toHaveTextContent(/downloaded chapters stay/i);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(fake.storage.clearImageCache).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('confirming clears the image cache once and reads the usage again', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    await screen.findByText('1.5 GB used');
    const before = fake.storage.usage.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Clear image cache' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(fake.storage.clearImageCache).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fake.storage.usage.mock.calls.length).toBeGreaterThan(before));
  });

  it('Delete all downloads is destructive, asks first, says what goes and what stays, then deletes', async () => {
    const fake = createFakeOffline();
    renderOffline(<DataAndStorage />, fake);
    const button = await screen.findByRole('button', { name: 'Delete all downloads' });
    expect(button).toHaveClass('btn--danger');
    await userEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: /Delete all downloads\?/ });
    expect(dialog).toHaveTextContent(/library and reading history are kept/i);
    expect(fake.storage.deleteAllDownloads).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.storage.deleteAllDownloads).toHaveBeenCalledTimes(1));
  });

  it('a failed clear shows a plain message and keeps the dialog open', async () => {
    const fake = createFakeOffline();
    fake.storage.clearImageCache.mockRejectedValue(new Error('disk'));
    renderOffline(<DataAndStorage />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Clear image cache' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Something went wrong');
  });
});

describe('accessibility', () => {
  it('has no violations, and with a confirmation open', async () => {
    const view = renderOffline(<DataAndStorage />, createFakeOffline());
    await screen.findByText('1.5 GB used');
    expect(await a11y(view.container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Delete all downloads' }));
    await screen.findByRole('dialog');
    expect(await a11y(document.body)).toEqual([]);
  });
});
