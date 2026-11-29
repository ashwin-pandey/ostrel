import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { createStubCore } from '@ostrel/core';
import { NOTICE_TEXT } from '@ostrel/shared';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { noPlatform, PlatformProvider } from '../../platform/Platform';
import { AppRoutes } from '../../shell/AppRoutes';
import { CoreProvider } from '../../shell/CoreProvider';
import { renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourceCatalogue } from '../browse/SourceCatalogue';
import { AddRepository } from '../browse/AddRepository';
import { About } from './About';
import { Backup } from './Backup';
import { More } from './More';

const a11y = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

describe('More', () => {
  it('lists Sources, Backup and restore, Advanced and About and legal, each linking to its screen', () => {
    renderWithCore(<More />, { platform: { appVersion: '0.1.0' } });
    const link = (name: string) => screen.getByRole('link', { name: new RegExp(name) });
    expect(link('Sources')).toHaveAttribute('href', '/browse');
    expect(link('Backup and restore')).toHaveAttribute('href', '/more/backup');
    expect(link('Downloads')).toHaveAttribute('href', '/more/downloads');
    expect(link('Data and storage')).toHaveAttribute('href', '/more/storage');
    expect(link('Advanced')).toHaveAttribute('href', '/more/advanced');
    expect(link('About and legal')).toHaveAttribute('href', '/more/about');
  });

  it('shows the app name, its version and that all data stays on the device', () => {
    renderWithCore(<More />, { platform: { appVersion: '0.1.0' } });
    expect(screen.getByText('Ostrel')).toBeInTheDocument();
    expect(screen.getByText(/Version 0\.1\.0/)).toBeInTheDocument();
    expect(screen.getByText(/all data stays on this device/i)).toBeInTheDocument();
  });

  it('has no signing row: nothing about Apple, signing, team or bundle ids', () => {
    const { container } = renderWithCore(<More />);
    expect(container.textContent).not.toMatch(/signing|Apple|team id|bundle id|provision/i);
  });

  it('is what the More tab shows', () => {
    render(
      <MemoryRouter initialEntries={['/more']}>
        <CoreProvider core={createStubCore()}>
          <AppRoutes />
        </CoreProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /Backup and restore/ })).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { container } = renderWithCore(<More />);
    expect(await a11y(container)).toEqual([]);
  });
});

describe('More: Hide NSFW', () => {
  const settings = (stored: Record<string, unknown> = {}) => ({
    get: vi.fn(async (key: string) => (key in stored ? stored[key] : key === 'hideNsfw' ? true : undefined)),
    set: vi.fn(async (key: string, value: unknown) => {
      stored[key] = value;
    }),
    subscribe: () => () => undefined,
  });

  it('shows a Hide NSFW content switch that is on by default', async () => {
    renderWithCore(<More />, { overrides: { settings: settings() } as never });
    const toggle = await screen.findByRole('checkbox', { name: /Hide NSFW content/ });
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.getByText(/mixed or adult/i)).toBeInTheDocument();
  });

  it('turning it off saves hideNsfw false, and on again saves true', async () => {
    const s = settings();
    renderWithCore(<More />, { overrides: { settings: s } as never });
    const toggle = await screen.findByRole('checkbox', { name: /Hide NSFW content/ });
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(s.set).toHaveBeenCalledWith('hideNsfw', false));
    await waitFor(() => expect(toggle).not.toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(s.set).toHaveBeenLastCalledWith('hideNsfw', true));
  });

  it('reflects a stored false', async () => {
    renderWithCore(<More />, { overrides: { settings: settings({ hideNsfw: false }) } as never });
    const toggle = await screen.findByRole('checkbox', { name: /Hide NSFW content/ });
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it('is disabled until the setting has loaded, so a tap cannot save a guess', async () => {
    const s = settings();
    s.get.mockImplementation(() => new Promise(() => undefined));
    renderWithCore(<More />, { overrides: { settings: s } as never });
    expect(await screen.findByRole('checkbox', { name: /Hide NSFW content/ })).toBeDisabled();
  });

  it('a mounted catalogue is fetched again after the change (its query key does not hold the setting)', async () => {
    const popular = vi.fn(async () => ({ items: [], hasNext: false }));
    renderWithCore(
      <Routes>
        <Route
          path="/browse/source/:sourceId"
          element={
            <>
              <More />
              <SourceCatalogue />
            </>
          }
        />
      </Routes>,
      { path: '/browse/source/70', overrides: { settings: settings(), browse: { popular }, sources: { listSources: async () => [sourceInfo({ id: 70 })] } } as never },
    );
    await waitFor(() => expect(popular).toHaveBeenCalledTimes(1));
    const toggle = await screen.findByRole('checkbox', { name: /Hide NSFW content/ });
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(popular).toHaveBeenCalledTimes(2));
  });

  it('has no accessibility violations', async () => {
    const { container } = renderWithCore(<More />, { overrides: { settings: settings() } as never });
    await screen.findByRole('checkbox', { name: /Hide NSFW content/ });
    expect(await a11y(container)).toEqual([]);
  });
});

describe('Backup', () => {
  const bytes = new TextEncoder().encode('{"format":"ostrel-backup"}');

  it('Create backup exports through core and hands the file to the share sheet', async () => {
    const exportFn = vi.fn(async () => bytes);
    const shareFile = vi.fn(async () => undefined);
    renderWithCore(<Backup />, { overrides: { backup: { export: exportFn } }, platform: { shareFile } });
    await userEvent.click(screen.getByRole('button', { name: /Create backup/ }));
    await waitFor(() => expect(shareFile).toHaveBeenCalledOnce());
    const file = (shareFile.mock.calls[0] as unknown as [{ name: string; mime: string; bytes: Uint8Array }])[0];
    expect(file.name).toMatch(/^ostrel-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(file.bytes).toBe(bytes);
    expect(await screen.findByRole('status')).toHaveTextContent(/Backup created/);
  });

  it('a failed backup shows a readable error without the raw message', async () => {
    renderWithCore(<Backup />, { overrides: { backup: { export: async () => Promise.reject(new Error('boom https://leak.example.invalid')) } } });
    await userEvent.click(screen.getByRole('button', { name: /Create backup/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not be created/i);
    expect(alert.textContent).not.toContain('leak.example.invalid');
  });

  it('Restore does nothing when the file picker is cancelled', async () => {
    const restore = vi.fn();
    renderWithCore(<Backup />, { overrides: { backup: { restore } }, platform: { pickFile: async () => null } });
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    expect(restore).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('Restore sends the chosen file to core and reports what came back', async () => {
    const restore = vi.fn(async () => ({ library: 0, categories: 2, history: 0, pendingRepos: [{ url: 'https://repo.example.invalid/x', name: 'My Repo' }] }));
    renderWithCore(<Backup />, { overrides: { backup: { restore } }, platform: { pickFile: async () => ({ name: 'b.json', bytes }) } });
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    expect(await screen.findByText(/Restored 2 categories/)).toBeInTheDocument();
    expect(restore).toHaveBeenCalledWith(bytes);
  });

  it('lists the repositories waiting for consent and never adds them itself', async () => {
    const add = vi.fn();
    const restore = async () => ({ library: 0, categories: 0, history: 0, pendingRepos: [{ url: 'https://repo.example.invalid/x', name: 'My Repo' }, { url: 'https://other.example.invalid/y', name: 'Other' }] });
    renderWithCore(<Backup />, { overrides: { backup: { restore }, repos: { add } }, platform: { pickFile: async () => ({ name: 'b.json', bytes }) } });
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    const list = await screen.findByRole('list', { name: 'Repositories waiting for you' });
    expect(within(list).getByText('My Repo')).toBeInTheDocument();
    expect(within(list).getByText('https://other.example.invalid/y')).toBeInTheDocument();
    expect(within(list).getAllByRole('link', { name: /^Add / })).toHaveLength(2);
    expect(screen.getByText(/Restoring never installs sources/)).toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
  });

  it('says when there was nothing to restore', async () => {
    renderWithCore(<Backup />, { overrides: { backup: { restore: async () => ({ library: 0, categories: 0, history: 0, pendingRepos: [] }) } }, platform: { pickFile: async () => ({ name: 'b.json', bytes }) } });
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    expect(await screen.findByText('Nothing to restore from this file.')).toBeInTheDocument();
  });

  it('a file that cannot be restored shows a readable error', async () => {
    renderWithCore(<Backup />, { overrides: { backup: { restore: async () => Promise.reject(new Error('bad format https://leak.example.invalid')) } }, platform: { pickFile: async () => ({ name: 'x.json', bytes }) } });
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Ostrel backup/);
    expect(alert.textContent).not.toContain('leak.example.invalid');
  });

  it('Add on a waiting repository opens the add screen with that address filled in', async () => {
    const restore = async () => ({ library: 0, categories: 0, history: 0, pendingRepos: [{ url: 'https://repo.example.invalid/x', name: 'My Repo' }] });
    renderWithCore(
      <Routes>
        <Route path="/more/backup" element={<Backup />} />
        <Route path="/browse/repositories/add" element={<AddRepository />} />
      </Routes>,
      { path: '/more/backup', overrides: { backup: { restore } }, platform: { pickFile: async () => ({ name: 'b.json', bytes }) } },
    );
    await userEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    await userEvent.click(await screen.findByRole('link', { name: 'Add My Repo' }));
    expect(await screen.findByLabelText('Index URL')).toHaveValue('https://repo.example.invalid/x');
  });

  it('explains what a backup holds and that restoring needs your consent', () => {
    renderWithCore(<Backup />);
    expect(screen.getByText(/never content or cached images/i)).toBeInTheDocument();
    expect(screen.getByText(/Restoring never installs sources/)).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { container } = renderWithCore(<Backup />);
    expect(await a11y(container)).toEqual([]);
  });
});

describe('About', () => {
  it('shows the name, the version and the no-sources statement', () => {
    renderWithCore(<About />, { platform: { appVersion: '0.1.0' } });
    expect(screen.getByRole('heading', { name: 'Ostrel' })).toBeInTheDocument();
    expect(screen.getByText('Version 0.1.0')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No sources included' })).toBeInTheDocument();
    expect(screen.getByText(/no affiliation with any content provider and hosts no content/)).toBeInTheDocument();
  });

  it('shows the repository notice word for word', () => {
    renderWithCore(<About />);
    expect(screen.getByText(NOTICE_TEXT)).toBeInTheDocument();
  });

  it('shows the contact and takedown address only when one is configured', () => {
    const { unmount } = renderWithCore(<About />, { platform: { projectContact: 'takedown@example.invalid' } });
    expect(screen.getByText('takedown@example.invalid')).toBeInTheDocument();
    unmount();
    renderWithCore(<About />);
    expect(screen.queryByText(/Contact and takedown/)).toBeNull();
  });

  it('states the licence and the privacy model', () => {
    renderWithCore(<About />);
    expect(screen.getByText(/Apache License 2\.0/)).toBeInTheDocument();
    expect(screen.getByText(/Everything stays on this device/)).toBeInTheDocument();
  });

  it('names no source or site and links nowhere off the app', () => {
    const { container } = renderWithCore(<About />, { platform: { projectContact: 'takedown@example.invalid' } });
    for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href') ?? '').not.toMatch(/^[a-z]+:/i);
    expect(container.textContent).not.toMatch(/https?:\/\//i);
  });

  it('has no accessibility violations', async () => {
    const { container } = renderWithCore(<About />);
    expect(await a11y(container)).toEqual([]);
  });
});

describe('routes', () => {
  it('the More screens are reachable from the tab', async () => {
    render(
      <MemoryRouter initialEntries={['/more']}>
        <CoreProvider core={createStubCore()}>
          <PlatformProvider platform={noPlatform}>
            <AppRoutes />
          </PlatformProvider>
        </CoreProvider>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('link', { name: /About and legal/ }));
    expect(await screen.findByRole('heading', { name: 'No sources included' })).toBeInTheDocument();
  });
});
