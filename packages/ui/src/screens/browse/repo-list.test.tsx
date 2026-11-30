import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { available, pkgRow, renderWithCore, repo } from '../../testing/test-utils';
import { Repositories } from './Repositories';
import { RepoSources } from './RepoSources';

const settings = { get: async () => false, set: async () => undefined, subscribe: () => () => undefined };
const a11y = async (c: HTMLElement) => (await axe.run(c, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 29, 12, 0) }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function state() {
  let repos = [
    repo({ id: 1, name: 'My Repo', url: 'https://repo.example.invalid/catalog', lastRefreshedAt: Date.UTC(2026, 10, 29, 10, 0) }),
    repo({ id: 2, name: 'Community Mirror', url: 'https://mirror.example.invalid/x', kind: 'apk', lastRefreshedAt: null }),
    repo({ id: 3, name: 'Moved Repo', url: 'https://moved.example.invalid/x', keyChanged: true }),
  ];
  const remove = vi.fn(async (id: number) => {
    repos = repos.filter((r) => r.id !== id);
  });
  return {
    remove,
    overrides: {
      repos: { list: async () => repos, remove },
      sources: { list: async () => [pkgRow({ id: 7, repoId: 2 })], available: async (id: number) => (id === 2 ? [available(), available({ pkgId: 'b' }), available({ pkgId: 'c' })] : [available()]) },
      settings,
    } as never,
  };
}
const list = (s = state()) => ({ s, view: renderWithCore(<Repositories />, { overrides: s.overrides }) });

/** One finger moving along x, as a swipe. */
const swipe = (el: HTMLElement, from: number, to: number, y = 0) => {
  fireEvent.touchStart(el, { touches: [{ clientX: from, clientY: 100 }] });
  fireEvent.touchMove(el, { touches: [{ clientX: to, clientY: 100 + y }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: to, clientY: 100 + y }] });
};
const card = async (name: RegExp) => screen.findByRole('link', { name });

describe('a repository row is one tappable card', () => {
  it('is a single link with the name, the kind, how many, when it was refreshed and a chevron', async () => {
    list();
    const row = await card(/My Repo/);
    expect(row).toHaveAttribute('href', '/browse/repositories/1');
    expect(within(row).getByText('My Repo')).toBeInTheDocument();
    expect(within(row).getByText('Signed catalog')).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByText('1 source')).toBeInTheDocument());
    expect(within(row).getByText(/Refreshed 2 h ago/)).toBeInTheDocument();
    expect(row.querySelector('.repo-card__chevron')).not.toBeNull();
  });

  it('names an Android repository by its kind and counts extensions, and says when it was never refreshed', async () => {
    list();
    const row = await card(/Community Mirror/);
    expect(within(row).getByText('Android extensions')).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByText('3 extensions')).toBeInTheDocument());
    expect(within(row).getByText('Not refreshed yet')).toBeInTheDocument();
  });

  it('shows the key-changed warning where it applies, and no count for hidden sources', async () => {
    list();
    const row = await card(/Moved Repo/);
    expect(within(row).getByText('Key changed')).toBeInTheDocument();
    expect(within(row).getByText(/sources hidden/)).toBeInTheDocument();
  });

  it('has no trash button, and no Remove button at all until a swipe reveals it', async () => {
    list();
    await card(/My Repo/);
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(document.querySelector('svg.lucide-trash-2, svg.lucide-trash')).toBeNull();
  });
});

describe('swiping a row to the left', () => {
  it('reveals a Remove action for that row, which opens the confirmation dialog', async () => {
    const { s } = list();
    const row = await card(/Community Mirror/);
    swipe(row, 300, 190);
    const remove = await screen.findByRole('button', { name: 'Remove Community Mirror' });
    await userEvent.click(remove);
    expect(screen.getByRole('dialog', { name: /Remove Community Mirror\?/ })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Community Mirror/ })).toBeNull());
    expect(s.remove).toHaveBeenCalledWith(2);
  });

  it('needs a real swipe: a short nudge or a mostly vertical drag reveals nothing', async () => {
    list();
    const row = await card(/My Repo/);
    swipe(row, 300, 285);
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    swipe(row, 300, 220, 160); // more down than across: the page is scrolling
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('a swipe to the right closes it again', async () => {
    list();
    const row = await card(/My Repo/);
    swipe(row, 300, 190);
    expect(await screen.findByRole('button', { name: 'Remove My Repo' })).toBeInTheDocument();
    swipe(row, 200, 320);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Remove My Repo/ })).toBeNull());
  });

  it('only one row is open at a time', async () => {
    list();
    swipe(await card(/My Repo/), 300, 190);
    expect(await screen.findByRole('button', { name: 'Remove My Repo' })).toBeInTheDocument();
    swipe(await card(/Community Mirror/), 300, 190);
    expect(await screen.findByRole('button', { name: 'Remove Community Mirror' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove My Repo' })).toBeNull();
  });

  it('a tap on an open row closes it instead of opening the repository', async () => {
    list();
    const row = await card(/My Repo/);
    swipe(row, 300, 190);
    await screen.findByRole('button', { name: 'Remove My Repo' });
    fireEvent.click(row);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove My Repo' })).toBeNull());
  });

  it('cancelling the dialog removes nothing and the row stays', async () => {
    const { s } = list();
    swipe(await card(/My Repo/), 300, 190);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove My Repo' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(s.remove).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: /My Repo/ })).toBeInTheDocument();
  });
});

describe('removal for keyboard and screen reader users', () => {
  it('is on the repository page: the Remove repository button, with the confirmation dialog (a swipe has no keyboard equivalent in the list)', async () => {
    const s = state();
    renderWithCore(
      <Routes>
        <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
        <Route path="/browse/repositories" element={<p>repositories screen</p>} />
      </Routes>,
      { path: '/browse/repositories/1', overrides: s.overrides },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Remove repository' }));
    expect(screen.getByRole('dialog', { name: /Remove My Repo\?/ })).toBeInTheDocument();
  });

  it('the list itself has no accessibility violations, closed or with an action revealed', async () => {
    const { view } = list();
    await card(/My Repo/);
    expect(await a11y(view.container)).toEqual([]);
    swipe(await card(/My Repo/), 300, 190);
    await screen.findByRole('button', { name: 'Remove My Repo' });
    expect(await a11y(view.container)).toEqual([]);
  });
});
