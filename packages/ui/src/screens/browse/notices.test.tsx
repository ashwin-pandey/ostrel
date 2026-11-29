import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { available, renderWithCore, repo } from '../../testing/test-utils';
import { Repositories } from './Repositories';
import { RepoSources } from './RepoSources';

const settings = { get: async () => false, set: async () => undefined, subscribe: () => () => undefined };

// These screens run on real timers (React Query and Testing Library need them), and a notice lasts three seconds: the tests wait.
vi.setConfig({ testTimeout: 15_000 });
afterEach(cleanup);

const sleep = async (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const gone = (text: string | RegExp) => waitFor(() => expect(screen.queryByText(text)).toBeNull(), { timeout: 4_500 });

function repoPage(refresh: () => Promise<'ok' | 'key-changed'>) {
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
    </Routes>,
    { path: '/browse/repositories/1', overrides: { repos: { list: async () => [repo()], refresh }, sources: { available: async () => [available()], list: async () => [] }, settings } as never },
  );
}
const refreshPage = async (u = userEvent.setup()) => u.click(await screen.findByRole('button', { name: 'Refresh repository' }));

describe('"Catalog refreshed." on a repository page', () => {
  it('disappears by itself after about three seconds', async () => {
    repoPage(async () => 'ok');
    await refreshPage();
    expect(await screen.findByText('Catalog refreshed.')).toBeInTheDocument();
    await sleep(2_000);
    expect(screen.getByText('Catalog refreshed.')).toBeInTheDocument();
    await gone('Catalog refreshed.');
  });

  it('is replaced by Refreshing with the brand loader while a new refresh runs, and the old timer does not hide the new notice', async () => {
    let release!: () => void;
    let calls = 0;
    repoPage(() => (++calls === 1 ? Promise.resolve('ok' as const) : new Promise((r) => (release = () => r('ok')))));
    const u = userEvent.setup();
    await refreshPage(u);
    expect(await screen.findByText('Catalog refreshed.')).toBeInTheDocument();
    await sleep(1_500);
    await refreshPage(u);
    expect(await screen.findByText('Refreshing…')).toBeInTheDocument();
    expect(screen.queryByText('Catalog refreshed.')).toBeNull();
    expect(document.querySelector('.note .ostrel-loader')).not.toBeNull();
    act(() => release());
    expect(await screen.findByText('Catalog refreshed.')).toBeInTheDocument();
    await sleep(1_700); // the first success's timer would have fired by now (3 s after it)
    expect(screen.getByText('Catalog refreshed.')).toBeInTheDocument();
    await gone('Catalog refreshed.');
  });

  it('an error notice stays until it is dismissed or the refresh is retried', async () => {
    let fail = true;
    repoPage(async () => {
      if (fail) throw new Error('boom');
      return 'ok';
    });
    const u = userEvent.setup();
    await refreshPage(u);
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();
    await sleep(3_500);
    expect(screen.getByText(/Something went wrong/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    await refreshPage(u);
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();
    fail = false;
    await refreshPage(u);
    expect(await screen.findByText('Catalog refreshed.')).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });
});

describe('the notices of the repository list', () => {
  const list = (refresh: () => Promise<'ok' | 'key-changed'>) => renderWithCore(<Repositories />, { overrides: { repos: { list: async () => [repo()], refresh }, sources: { available: async () => [] } } as never });
  const refresh = async (u = userEvent.setup()) => u.click(await screen.findByRole('button', { name: 'Refresh' }));

  it('"Repositories refreshed." disappears by itself', async () => {
    list(async () => 'ok');
    await refresh();
    expect(await screen.findByText('Repositories refreshed.')).toBeInTheDocument();
    await gone('Repositories refreshed.');
  });

  it('the key-changed notice goes the same way', async () => {
    list(async () => 'key-changed');
    await refresh();
    expect(await screen.findByText(/signing key changed for 1 repository/)).toBeInTheDocument();
    await gone(/signing key changed/);
  });

  it('an error notice has a Dismiss button and stays until it is used', async () => {
    list(async () => {
      throw new Error('x');
    });
    const u = userEvent.setup();
    await refresh(u);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await sleep(3_500);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
