import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { RepoFetchError } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { available, pkgRow, renderWithCore, repo } from '../../testing/test-utils';
import { Repositories } from './Repositories';
import { RepoSources } from './RepoSources';

const settings = { get: async () => false, set: async () => undefined, subscribe: () => () => undefined };
const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

// What core does on remove: the repository row and its cache go; its installed packages are switched off (repo_id is
// cleared, enabled = 0) but stay installed; manga rows are untouched. No UninstallBlockedError here: that belongs to
// `sources.uninstall`.
function state(pkgs = [pkgRow({ id: 7, repoId: 1 }), pkgRow({ id: 8, repoId: 1, pkgId: 'com.example.two' }), pkgRow({ id: 9, repoId: 2, pkgId: 'com.example.other' })]) {
  let repos = [repo(), repo({ id: 2, name: 'Community Mirror', url: 'https://mirror.example.invalid/x' })];
  const remove = vi.fn(async (id: number) => {
    repos = repos.filter((r) => r.id !== id);
  });
  return {
    remove,
    overrides: { repos: { list: async () => repos, remove }, sources: { list: async () => pkgs, available: async () => [available()] }, settings } as never,
  };
}

function repoPage(s: ReturnType<typeof state>) {
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
      <Route path="/browse/repositories" element={<p>repositories screen</p>} />
    </Routes>,
    { path: '/browse/repositories/1', overrides: s.overrides },
  );
}

describe('removing a repository from its page', () => {
  it('has a Remove repository button that asks first and says what happens', async () => {
    const s = state();
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    const dialog = screen.getByRole('dialog', { name: /Remove My Repo\?/ });
    expect(dialog).toHaveTextContent('2 installed sources from it will be switched off, not uninstalled');
    expect(dialog).toHaveTextContent('Your library and reading history are kept');
    expect(dialog).toHaveTextContent(/notice/i);
    expect(s.remove).not.toHaveBeenCalled();
  });

  it('counts only the sources of this repository, and says so when there are none', async () => {
    const s = state([pkgRow({ id: 9, repoId: 2, pkgId: 'com.example.other' })]);
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('No sources are installed from it');
  });

  it('uses the singular for one source', async () => {
    const s = state([pkgRow({ id: 7, repoId: 1 })]);
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('1 installed source from it will be switched off');
  });

  it('Cancel closes the dialog and removes nothing', async () => {
    const s = state();
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(s.remove).not.toHaveBeenCalled();
  });

  it('Remove calls core.repos.remove for this repository and goes back to the list', async () => {
    const s = state();
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('repositories screen')).toBeInTheDocument();
    expect(s.remove).toHaveBeenCalledTimes(1);
    expect(s.remove).toHaveBeenCalledWith(1);
  });

  it('is busy while removing: one call however often it is tapped', async () => {
    let release: () => void = () => undefined;
    const s = state();
    s.remove.mockImplementation(() => new Promise<void>((r) => (release = r)));
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' });
    await userEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    await userEvent.click(confirm);
    expect(s.remove).toHaveBeenCalledTimes(1);
    release();
    expect(await screen.findByText('repositories screen')).toBeInTheDocument();
  });

  it('a failure keeps the dialog open with a typed message, never the error text', async () => {
    const s = state();
    s.remove.mockRejectedValue(new RepoFetchError('NETWORK', 'secret.example.invalid'));
    repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Could not reach the repository');
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    expect(screen.queryByText('repositories screen')).toBeNull();
  });

  it('has no accessibility violations with the dialog open', async () => {
    const s = state();
    const { container } = repoPage(s);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    expect(await a11y(container)).toEqual([]);
  });
});

describe('removing a repository from the list', () => {
  const list = (s: ReturnType<typeof state>) => renderWithCore(<Repositories />, { overrides: s.overrides });
  const press = async (name: RegExp, ms = 600) => {
    const row = await screen.findByRole('link', { name });
    fireEvent.pointerDown(row);
    await new Promise((r) => setTimeout(r, ms));
    return row;
  };

  it('a long press on a row opens the same confirmation for that repository', async () => {
    const s = state();
    list(s);
    await press(/Community Mirror/);
    expect(await screen.findByRole('dialog', { name: /Remove Community Mirror\?/ })).toHaveTextContent('1 installed source from it');
  });

  it('a short press only navigates and a released press never opens the dialog', async () => {
    const s = state();
    list(s);
    const row = await screen.findByRole('link', { name: /Community Mirror/ });
    fireEvent.pointerDown(row);
    fireEvent.pointerUp(row);
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirming removes it and the row disappears', async () => {
    const s = state();
    list(s);
    await press(/Community Mirror/);
    await userEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Community Mirror/ })).toBeNull());
    expect(s.remove).toHaveBeenCalledWith(2);
  });

  it('a swipe to the left reveals a Remove button, because a long press is not discoverable', async () => {
    const s = state();
    list(s);
    const row = await screen.findByRole('link', { name: /Community Mirror/ });
    fireEvent.touchStart(row, { touches: [{ clientX: 300, clientY: 100 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: 190, clientY: 100 }] });
    fireEvent.touchEnd(row, { changedTouches: [{ clientX: 190, clientY: 100 }] });
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Community Mirror' }));
    expect(screen.getByRole('dialog', { name: /Remove Community Mirror\?/ })).toBeInTheDocument();
  });
});
