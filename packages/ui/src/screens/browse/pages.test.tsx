import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { SourcePkg } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { available, installPlan, pkgRow, renderWithCore, repo, sourceInfo, updatePlan } from '../../testing/test-utils';
import { Repositories } from './Repositories';
import { RepoSources } from './RepoSources';
import { SourcesList } from './SourcesList';

const settingsHide = (initial = true) => {
  let value = initial;
  return {
    get: vi.fn(async () => value),
    set: vi.fn(async (_k: string, v: boolean) => {
      value = v;
    }),
    subscribe: () => () => undefined,
  };
};

function renderRepoSources(overrides: Record<string, unknown>, repoId = 1) {
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
      <Route path="/browse/repositories" element={<p>repositories screen</p>} />
    </Routes>,
    { path: `/browse/repositories/${repoId}`, overrides: overrides as never },
  );
}

const catalogue = [
  available({ pkgId: 'com.example.one', name: 'Example Source', contentWarning: 'safe', sources: [{ key: 'en', name: 'Example Source', lang: 'en' }] }),
  available({ pkgId: 'com.example.two', name: 'Sample Mix', contentWarning: 'mixed', version: 1, sources: [{ key: 'en', name: 'Sample Mix', lang: 'en' }] }),
  available({ pkgId: 'com.example.three', name: 'Demo Catalogue', contentWarning: 'safe', version: 5, state: 'installed', installedVersion: 5, sources: [{ key: 'es', name: 'Demo Catalogue', lang: 'es' }] }),
  available({ pkgId: 'com.example.four', name: 'Test Archive', contentWarning: 'safe', version: 2, state: 'update', installedVersion: 1, sources: [{ key: 'en', name: 'Test Archive', lang: 'en' }] }),
  available({ pkgId: 'com.example.five', name: 'Adults Only', contentWarning: 'nsfw', version: 1, sources: [{ key: 'en', name: 'Adults Only', lang: 'en' }] }),
];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 29, 12, 0) }));
afterEach(() => vi.useRealTimers());

describe('Repositories', () => {
  it('lists repositories with host, source count and key status', async () => {
    renderWithCore(<Repositories />, {
      overrides: {
        repos: { list: async () => [repo(), repo({ id: 2, name: 'Community Mirror', url: 'https://mirror.example.invalid/x', keyChanged: true })] },
        sources: { available: async (id: number) => (id === 1 ? [available(), available({ pkgId: 'b' })] : []) },
      },
    });
    const rows = await screen.findAllByRole('link', { name: /My Repo|Community Mirror/ });
    expect(rows).toHaveLength(2);
    const first = rows[0]!;
    expect(within(first).getByText('repo.example.invalid')).toBeInTheDocument();
    await waitFor(() => expect(within(first).getByText(/2 sources/)).toBeInTheDocument());
    expect(within(first).getByText('Key pinned')).toBeInTheDocument();
    const second = rows[1]!;
    expect(within(second).getByText('Key changed')).toBeInTheDocument();
    expect(within(second).getByText(/sources hidden/)).toBeInTheDocument();
  });

  it('never calls available() for a repository whose key changed', async () => {
    const availableFn = vi.fn(async () => []);
    renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [repo({ keyChanged: true })] }, sources: { available: availableFn } } });
    await screen.findByText('Key changed');
    expect(availableFn).not.toHaveBeenCalled();
  });

  it('shows how long ago the repositories were refreshed', async () => {
    renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [repo({ lastRefreshedAt: Date.UTC(2026, 10, 29, 10, 0) })] }, sources: { available: async () => [] } } });
    expect(await screen.findByText(/Refreshed 2 h ago/)).toBeInTheDocument();
  });

  it('Refresh refreshes every repository and reports a changed key', async () => {
    const refresh = vi.fn(async (id: number) => (id === 2 ? ('key-changed' as const) : ('ok' as const)));
    renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [repo(), repo({ id: 2, name: 'Other' })], refresh }, sources: { available: async () => [] } } });
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('status')).toHaveTextContent(/signing key changed/i);
  });

  it('with no repositories it says so and offers Add repository; nothing is suggested', async () => {
    const { container } = renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [] } } });
    expect(await screen.findByText('No repositories yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add repository' })).toHaveAttribute('href', '/browse/repositories/add');
    expect(container.textContent).not.toMatch(/https?:\/\//);
  });

  it('shows a readable error when the list cannot be loaded, with Retry', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('db locked')).mockResolvedValue([]);
    renderWithCore(<Repositories />, { overrides: { repos: { list } } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No repositories yet')).toBeInTheDocument();
  });
});

describe('RepoSources', () => {
  const base = () => ({ repos: { list: async () => [repo()] }, sources: { available: async () => catalogue }, settings: settingsHide(false) });

  it('lists the packages with warning chips and the right action; nothing is preselected', async () => {
    renderRepoSources(base());
    expect(await screen.findByText('Example Source')).toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    const mix = screen.getByText('Sample Mix').closest('li')!;
    expect(within(mix).getByText('Mixed')).toBeInTheDocument();
    expect(within(mix).getByRole('button', { name: 'Install Sample Mix' })).toBeInTheDocument();
    const installed = screen.getByText('Demo Catalogue').closest('li')!;
    expect(within(installed).getByText('Installed')).toBeInTheDocument();
    expect(within(installed).queryByRole('button', { name: /Install/ })).toBeNull();
    const update = screen.getByText('Test Archive').closest('li')!;
    expect(within(update).getByText('Update')).toBeInTheDocument();
    expect(within(update).getByRole('button', { name: 'Review update of Test Archive' })).toBeInTheDocument();
  });

  it('Hide NSFW hides mixed and NSFW packages; turning it off shows them', async () => {
    const settings = settingsHide(false);
    renderRepoSources({ ...base(), settings });
    await screen.findByText('Example Source');
    expect(screen.getByText('Sample Mix')).toBeInTheDocument();
    expect(screen.getByText('Adults Only')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide NSFW' }));
    await waitFor(() => expect(screen.queryByText('Sample Mix')).toBeNull());
    expect(screen.queryByText('Adults Only')).toBeNull();
    expect(screen.getByText('Example Source')).toBeInTheDocument();
    expect(settings.set).toHaveBeenCalledWith('hideNsfw', true);
    await userEvent.click(screen.getByRole('button', { name: 'Hide NSFW' }));
    expect(await screen.findByText('Sample Mix')).toBeInTheDocument();
  });

  it('starts with Hide NSFW on when the setting is on (the default)', async () => {
    renderRepoSources({ ...base(), settings: settingsHide(true) });
    await screen.findByText('Example Source');
    expect(screen.getByRole('button', { name: 'Hide NSFW' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Adults Only')).toBeNull();
  });

  it('the search box says what it searches', async () => {
    renderRepoSources(base());
    await screen.findByText('Example Source');
    expect(screen.getByPlaceholderText('Search sources')).toBeInTheDocument();
  });

  it('filters by language and by the search box', async () => {
    renderRepoSources(base());
    await screen.findByText('Example Source');
    await userEvent.click(screen.getByRole('button', { name: /^Languages/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Spanish/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('Example Source')).toBeNull();
    expect(screen.getByText('Demo Catalogue')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Languages/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Spanish/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sources' }), 'archive');
    expect(screen.getByText('Test Archive')).toBeInTheDocument();
    expect(screen.queryByText('Example Source')).toBeNull();
  });

  it('Install opens the install sheet for that package only after core verified the plan', async () => {
    const planInstall = vi.fn(async () => installPlan());
    renderRepoSources({ ...base(), sources: { available: async () => catalogue, planInstall } });
    await userEvent.click(await screen.findByRole('button', { name: 'Install Example Source' }));
    expect(planInstall).toHaveBeenCalledWith(1, 'com.example.one');
    expect(await screen.findByRole('dialog', { name: 'Install Example Source' })).toBeInTheDocument();
  });

  it('confirming installs once with confirm true, refreshes the list and closes the sheet', async () => {
    let state: 'available' | 'installed' = 'available';
    const install = vi.fn<(plan: unknown, confirm: boolean) => Promise<SourcePkg>>(async () => {
      state = 'installed';
      return pkgRow();
    });
    renderRepoSources({
      ...base(),
      sources: {
        available: async () => [available({ state, installedVersion: state === 'installed' ? 3 : null })],
        planInstall: async () => installPlan(),
        install,
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Install Example Source' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(install).toHaveBeenCalledOnce();
    expect(install.mock.calls[0]).toEqual([installPlan(), true]);
    expect(await screen.findByText('Installed')).toBeInTheDocument();
  });

  it('shows a readable error in the sheet when the install fails and keeps it open', async () => {
    const install = vi.fn(async () => Promise.reject(Object.assign(new Error('sha mismatch https://leak.example.invalid'), { name: 'PackageError' })));
    renderRepoSources({ ...base(), sources: { available: async () => catalogue, planInstall: async () => installPlan(), install } });
    await userEvent.click(await screen.findByRole('button', { name: 'Install Example Source' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Install' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('leak.example.invalid');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a failing plan shows an error instead of an install sheet', async () => {
    renderRepoSources({ ...base(), sources: { available: async () => catalogue, planInstall: async () => Promise.reject(Object.assign(new Error('x'), { name: 'DowngradeError' })) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Install Example Source' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Review opens the update approval sheet and Approve applies it once', async () => {
    const planUpdate = vi.fn(async () => updatePlan({ pkgRowId: 9 }));
    const applyUpdate = vi.fn<(plan: unknown, confirm: boolean) => Promise<SourcePkg>>(async () => pkgRow());
    renderRepoSources({ ...base(), sources: { available: async () => catalogue, list: async () => [pkgRow({ id: 9, pkgId: 'com.example.four', repoId: 1 })], planUpdate, applyUpdate } });
    await userEvent.click(await screen.findByRole('button', { name: 'Review update of Test Archive' }));
    expect(planUpdate).toHaveBeenCalledWith(9);
    await userEvent.click(await screen.findByRole('checkbox', { name: /approve what was added/i }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and update' }));
    await waitFor(() => expect(applyUpdate).toHaveBeenCalledOnce());
    expect(applyUpdate.mock.calls[0]![1]).toBe(true);
  });

  it('a repository whose key changed shows the key-changed screen and no source list', async () => {
    const availableFn = vi.fn(async () => catalogue);
    const { container } = renderRepoSources({ repos: { list: async () => [repo({ keyChanged: true })] }, sources: { available: availableFn }, settings: settingsHide() });
    expect(await screen.findByRole('alert')).toHaveTextContent(/signing key changed/i);
    expect(container.querySelector('[data-testid="source-list"]')).toBeNull();
    expect(availableFn).not.toHaveBeenCalled();
  });

  it('removing a key-changed repository calls core and returns to the list', async () => {
    const remove = vi.fn(async () => undefined);
    renderRepoSources({ repos: { list: async () => [repo({ keyChanged: true })], remove }, sources: { available: async () => [] }, settings: settingsHide() });
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('repositories screen')).toBeInTheDocument();
    expect(remove).toHaveBeenCalledWith(1);
  });

  it('an unknown repository id shows a not-found message', async () => {
    renderRepoSources({ repos: { list: async () => [] }, sources: { available: async () => [] }, settings: settingsHide() }, 99);
    expect(await screen.findByText(/no longer exists/i)).toBeInTheDocument();
  });
});

describe('SourcesList', () => {
  it('with no sources installed it says so and points to the repositories', async () => {
    renderWithCore(<SourcesList />, { overrides: { sources: { listSources: async () => [], checkUpdates: async () => [] } } });
    expect(await screen.findByText('No sources installed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to repositories' })).toHaveAttribute('href', '/browse/repositories');
  });

  it('lists installed sources and offers a review for one with an update', async () => {
    const planUpdate = vi.fn(async () => updatePlan());
    renderWithCore(<SourcesList />, {
      overrides: {
        sources: {
          listSources: async () => [sourceInfo(), sourceInfo({ id: 71, pkgRowId: 8, name: 'Demo Catalogue', lang: 'es', contentWarning: 'mixed' })],
          checkUpdates: async () => [{ pkgRowId: 7, pkgId: 'com.example.one', name: 'Example Source', from: 3, to: 4, requiresReapproval: true }],
          planUpdate,
        },
      },
    });
    const row = (await screen.findByText('Example Source')).closest('li')!;
    expect(within(row).getByText(/EN/)).toBeInTheDocument();
    expect(within(row).getByText('v3 → v4')).toBeInTheDocument();
    expect(within(screen.getByText('Demo Catalogue').closest('li')!).getByText('Mixed')).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Review update of Example Source' }));
    expect(planUpdate).toHaveBeenCalledWith(7);
    expect(await screen.findByRole('dialog', { name: 'Update needs your approval' })).toBeInTheDocument();
  });

  it('a failing update check does not hide the list', async () => {
    renderWithCore(<SourcesList />, { overrides: { sources: { listSources: async () => [sourceInfo()], checkUpdates: async () => Promise.reject(new Error('offline')) } } });
    expect(await screen.findByText('Example Source')).toBeInTheDocument();
  });

  it('a disabled source is labelled', async () => {
    renderWithCore(<SourcesList />, { overrides: { sources: { listSources: async () => [sourceInfo({ enabled: false })], checkUpdates: async () => [] } } });
    expect(await screen.findByText('Disabled')).toBeInTheDocument();
  });
});

describe('accessibility', () => {
  const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);

  it('Repositories, RepoSources and SourcesList have no violations; every button has a name', async () => {
    const a = renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [repo(), repo({ id: 2, keyChanged: true })] }, sources: { available: async () => catalogue } } });
    await screen.findByText('Key changed');
    expect(await run(a.container)).toEqual([]);
    a.unmount();
    const b = renderRepoSources({ repos: { list: async () => [repo()] }, sources: { available: async () => catalogue }, settings: settingsHide(false) });
    await screen.findByText('Example Source');
    expect(await run(b.container)).toEqual([]);
    for (const btn of screen.getAllByRole('button')) expect(btn).toHaveAccessibleName();
    b.unmount();
    const c = renderWithCore(<SourcesList />, { overrides: { sources: { listSources: async () => [sourceInfo()], checkUpdates: async () => [] } } });
    await screen.findByText('Example Source');
    expect(await run(c.container)).toEqual([]);
  });
});
