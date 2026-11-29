import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { renderWithCore, repo, sourceInfo } from '../testing/test-utils';
import { createFakeOffline, renderOffline } from '../testing/offline-fakes';
import { DataAndStorage } from './storage/DataAndStorage';
import { RepoSources } from './browse/RepoSources';
import { Library } from './library/Library';
import { Updates } from './updates/Updates';
import { Backup } from './settings/Backup';
import { AddRepository } from './browse/AddRepository';
import { RemoveRepository } from './browse/RemoveRepository';
import { SourceSettings } from './browse/SourceSettings';

const never = () => new Promise<never>(() => undefined);

/** A button that started a request: busy, disabled, its own label kept, and a loader that is decorative (the label already names it). */
function expectBusyButton(name: string | RegExp) {
  const button = screen.getByRole('button', { name });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute('aria-busy', 'true');
  const loader = button.querySelector('.ostrel-loader');
  expect(loader).not.toBeNull();
  expect(loader).toHaveAttribute('aria-hidden', 'true');
  expect(within(button).queryByRole('status')).toBeNull();
}

describe('loaders where the app waits (brand loader, one pattern)', () => {
  it('Remove repository: the confirm button shows the loader while core removes it', async () => {
    renderWithCore(<RemoveRepository repo={repo({ id: 3, name: 'Mine' })} onClose={() => undefined} />, { overrides: { repos: { remove: never } } as never });
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expectBusyButton('Removing…');
  });

  it('Add repository: Preview shows the loader while the repository is fetched', async () => {
    renderWithCore(<AddRepository />, { overrides: { repos: { preview: never } } as never });
    await userEvent.type(screen.getByRole('textbox'), 'https://repo.example.invalid/catalog');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expectBusyButton('Checking…');
  });

  it('Source settings: waiting for the definitions shows a named loader in a box that keeps its size', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId/settings" element={<SourceSettings />} />
      </Routes>,
      { path: '/browse/source/70/settings', overrides: { sources: { preferences: never, listSources: async () => [sourceInfo({ id: 70 })] } } as never },
    );
    const loader = await screen.findByRole('status', { name: 'Loading settings' });
    expect(loader.closest('.loading')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('loaders on the main tabs and in settings', () => {
  it('Library: while the installed sources load, a named loader in a box that keeps its size', () => {
    renderWithCore(<Library />, { overrides: { sources: { list: never } } as never });
    const loader = screen.getByRole('status', { name: 'Loading library' });
    expect(loader.closest('.loading')).toHaveAttribute('aria-busy', 'true');
  });

  it('Updates: while the feed loads, a named loader', async () => {
    const fake = createFakeOffline();
    fake.updates.feed = vi.fn(never) as never;
    renderOffline(
      <Routes>
        <Route path="/updates" element={<Updates />} />
      </Routes>,
      fake,
      { path: '/updates' },
    );
    const loader = await screen.findByRole('status', { name: 'Loading updates' });
    expect(loader.closest('.loading')).toHaveAttribute('aria-busy', 'true');
  });

  it('Backup: the row that started the work swaps its icon for the loader and keeps its size', async () => {
    renderWithCore(<Backup />, { overrides: { backup: { export: never } } as never });
    const row = screen.getByRole('button', { name: /Create backup/ });
    expect(row.querySelector('.ostrel-loader')).toBeNull();
    await userEvent.click(row);
    expect(row).toBeDisabled();
    expect(row).toHaveAttribute('aria-busy', 'true');
    expect(row.querySelector('.ostrel-loader')).toHaveAttribute('aria-hidden', 'true');
    expect(row.querySelector('svg:not(.ostrel-loader svg)')).toBeNull(); // the icon is gone, not shown beside the loader
  });
});

describe('loaders in sheets and repository screens', () => {
  it('Data and storage: the confirm button shows the loader while it works', async () => {
    const fake = createFakeOffline();
    fake.storage.deleteAllDownloads = vi.fn(never) as never;
    renderOffline(<DataAndStorage />, fake);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete all downloads' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expectBusyButton('Working…');
  });

  it('Repository sources: while the catalog loads, a named loader in a box that keeps its size', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
      </Routes>,
      { path: '/browse/repositories/1', overrides: { repos: { list: async () => [repo()] }, sources: { available: never } } as never },
    );
    const loader = await screen.findByRole('status', { name: 'Loading sources' });
    expect(loader.closest('.loading')).toHaveAttribute('aria-busy', 'true');
  });
});

