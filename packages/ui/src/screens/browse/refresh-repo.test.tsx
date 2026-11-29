import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { RepoFetchError, RepoKeyChangedError, type AvailablePackage, type Repo } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { available, renderWithCore, repo } from '../../testing/test-utils';
import { RepoSources } from './RepoSources';

const settings = { get: async () => false, set: async () => undefined, subscribe: () => () => undefined };
const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

/** A stateful fake: refresh swaps the catalog (and optionally flips the key), like a real refresh would. */
function setup(refresh: (id: number) => Promise<'ok' | 'key-changed'>, opts: { after?: AvailablePackage[] } = {}) {
  let repoRow: Repo = repo();
  let catalog = [available({ pkgId: 'com.example.old', name: 'Old Source' })];
  const refreshSpy = vi.fn(async (id: number) => {
    const result = await refresh(id);
    if (result === 'key-changed') repoRow = repo({ keyChanged: true, servedSigningKey: 'b'.repeat(64) });
    else if (opts.after) catalog = opts.after;
    return result;
  });
  const availableSpy = vi.fn(async () => catalog);
  const view = renderWithCore(
    <Routes>
      <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
    </Routes>,
    { path: '/browse/repositories/1', overrides: { repos: { list: async () => [repoRow], refresh: refreshSpy }, sources: { available: availableSpy }, settings } as never },
  );
  return { ...view, refreshSpy, availableSpy };
}

describe('RepoSources: Refresh', () => {
  it('has a Refresh button that refreshes this repository only and shows the new catalog', async () => {
    const env = setup(async () => 'ok', { after: [available({ pkgId: 'com.example.new', name: 'New Source' })] });
    expect(await screen.findByText('Old Source')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh repository' }));
    expect(await screen.findByText('New Source')).toBeInTheDocument();
    expect(screen.queryByText('Old Source')).toBeNull();
    expect(env.refreshSpy).toHaveBeenCalledTimes(1);
    expect(env.refreshSpy).toHaveBeenCalledWith(1);
    expect(screen.getByText('Catalog refreshed.')).toBeInTheDocument();
  });

  it('is busy while refreshing: disabled, so a second tap does nothing', async () => {
    let release: (v: 'ok') => void = () => undefined;
    const env = setup(() => new Promise((r) => (release = r)));
    await screen.findByText('Old Source');
    const button = screen.getByRole('button', { name: 'Refresh repository' });
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText('Refreshing…')).toBeInTheDocument();
    await userEvent.click(button);
    expect(env.refreshSpy).toHaveBeenCalledTimes(1);
    release('ok');
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it('a network failure reads as its own message, never the error text', async () => {
    setup(async () => {
      throw new RepoFetchError('NETWORK', 'ENOTFOUND secret.example.invalid');
    });
    await screen.findByText('Old Source');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh repository' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not reach the repository');
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    expect(screen.getByText('Old Source')).toBeInTheDocument(); // the old catalog stays
  });

  it('a thrown RepoKeyChangedError says the key changed', async () => {
    setup(async () => {
      throw new RepoKeyChangedError();
    });
    await screen.findByText('Old Source');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The signing key of this repository changed.');
  });

  it('a key-changed result switches to the key-changed screen: no sources, no Refresh', async () => {
    setup(async () => 'key-changed');
    await screen.findByText('Old Source');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh repository' }));
    await waitFor(() => expect(screen.queryByText('Old Source')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Refresh repository' })).toBeNull();
    expect(screen.getByRole('main')).toHaveTextContent(/signing key/i);
  });

  it('has no accessibility violations', async () => {
    const { container } = setup(async () => 'ok');
    await screen.findByText('Old Source');
    expect(await a11y(container)).toEqual([]);
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Refresh repository' })).toBeInTheDocument();
  });
});
