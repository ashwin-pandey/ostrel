import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStubCore, NotImplementedError } from '@ostrel/core';
import { describe, expect, it } from 'vitest';
import { renderWithCore } from '../../testing/test-utils';
import { DownloadQueue } from '../downloads/DownloadQueue';
import { Updates } from '../updates/Updates';
import { DataAndStorage } from './DataAndStorage';

// A Core whose Phase 4 services are not built yet (or fail) throws NotImplementedError at once. Every Phase 4 screen must
// show an error state with a way to retry, and never crash or show a blank page.
const settings = { get: async (k: string) => (k === 'libraryGridColumns' ? 3 : undefined), set: async () => undefined, subscribe: () => () => undefined };
const stub = () => createStubCore({ settings } as never);

describe('Phase 4 screens on a Core whose services throw', () => {
  it('sanity: the stub really throws NotImplementedError synchronously', () => {
    expect(() => stub().storage.usage()).toThrow(NotImplementedError);
    expect(() => stub().downloads.list()).toThrow(NotImplementedError);
    expect(() => stub().updates.feed({ limit: 1 })).toThrow(NotImplementedError);
  });

  it('Data and storage shows an error with Retry, not a crash, and still offers the settings', async () => {
    renderWithCore(<DataAndStorage />, { core: stub() });
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Download cap' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' })); // retrying fails the same way, calmly
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('Data and storage clear actions report a failure plainly in their dialog', async () => {
    renderWithCore(<DataAndStorage />, { core: stub() });
    await userEvent.click(await screen.findByRole('button', { name: 'Delete all downloads' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
    expect(screen.getByRole('dialog', { name: /Delete all downloads\?/ })).toBeInTheDocument();
  });

  it('the download queue shows an empty queue and no crash', async () => {
    renderWithCore(<DownloadQueue />, { core: stub() });
    expect(await screen.findByText('Nothing is downloading')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Wi-Fi only' })).toBeInTheDocument();
  });

  it('the Updates feed shows an error with Retry, and the update button does not crash', async () => {
    renderWithCore(<Updates />, { core: stub() });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Update library' }));
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
  });
});
