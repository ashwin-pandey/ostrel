import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore } from '../../testing/test-utils';
import { createScriptedCore, titles, type ScriptedSource } from '../../testing/scripted-core';
import { GlobalSearch } from './GlobalSearch';
import { SourceCatalogue } from './SourceCatalogue';

// These screens run on the real Core: the real invoker (validation), BrowseService and LibraryService, a real database.
// Only the sandbox is scripted. Everything else in this folder uses a stub Core.

vi.setConfig({ testTimeout: 15_000 });
beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));
afterEach(() => vi.unstubAllGlobals());

const src = (id: number, over: Partial<ScriptedSource> = {}): ScriptedSource => ({ id, key: `k${id}`, name: `Source ${id}`, lang: 'en', script: () => titles(`Series ${id}`), ...over });

describe('SourceCatalogue on the real Core', () => {
  const open = async (sources: ScriptedSource[], path = '/browse/source/1?tab=popular') => {
    const env = await createScriptedCore(sources);
    const view = renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
      </Routes>,
      { core: env.core, path },
    );
    return { ...env, ...view };
  };

  it('lists what the source returned and stores it in the database', async () => {
    const env = await open([src(1, { script: () => titles('Orbit Garden', 'Night Tide') })]);
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Night Tide/ })).toBeInTheDocument();
    expect(await env.ports.db.query('SELECT 1 FROM manga')).toHaveLength(2);
    expect(env.calls[0]).toMatchObject({ sourceId: 1, method: 'getPopular', args: [1] });
  });

  it('marks a series that is already in the library', async () => {
    const env = await createScriptedCore([src(1, { script: () => titles('Orbit Garden', 'Night Tide') })]);
    const m = await env.core.library.upsertFromSource(1, { key: '/orbit-garden', title: 'Orbit Garden' });
    await env.core.library.setInLibrary(m.id, true);
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
      </Routes>,
      { core: env.core, path: '/browse/source/1' },
    );
    const inLib = await screen.findByRole('link', { name: /Orbit Garden/ });
    const other = await screen.findByRole('link', { name: /Night Tide/ });
    expect(within(inLib).queryByText(/in library/i)).not.toBeNull();
    expect(within(other).queryByText(/in library/i)).toBeNull();
  });

  it('the source search box says what it searches', async () => {
    await open([src(1, { script: ({ method }) => titles(method) })], '/browse/source/1');
    await userEvent.click(await screen.findByRole('button', { name: 'Search this source' }));
    expect(screen.getByPlaceholderText('Search this source')).toBeInTheDocument();
  });

  it('Latest uses getLatest and a search goes to the source with the typed text', async () => {
    const env = await open([src(1, { script: ({ method, args }) => titles(method === 'search' ? `Found ${String(args[1])}` : method) })], '/browse/source/1?tab=latest');
    expect(await screen.findByRole('link', { name: /getLatest/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Search this source' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search this source' }), 'zed{Enter}');
    expect(await screen.findByRole('link', { name: /Found zed/ })).toBeInTheDocument();
    expect(env.calls.at(-1)).toMatchObject({ method: 'search', args: [1, 'zed', {}] });
  });

  it('a source that fails shows a retryable error, and Retry fetches again', async () => {
    let fail = true;
    const env = await open([src(1, { script: () => (fail ? Promise.reject(new Error('https://secret.example.invalid exploded')) : titles('Back Again')) })]);
    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByRole('link', { name: /Back Again/ })).toBeInTheDocument();
    expect(env.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('filters come from the source and are sent with the search', async () => {
    const def = [{ type: 'toggle', key: 'raw', label: 'Raw only' }];
    const env = await open([src(1, { script: ({ method }) => (method === 'getFilters' ? def : titles('Plain')) })]);
    await screen.findByRole('link', { name: /Plain/ });
    await userEvent.click(screen.getByRole('tab', { name: 'Filter' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: /Raw only/ }));
    await userEvent.click(screen.getByRole('button', { name: /apply|show results/i }));
    await waitFor(() => expect(env.calls.at(-1)).toMatchObject({ method: 'search', args: [1, '', { raw: true }] }));
  });
});

describe('GlobalSearch placeholder', () => {
  it('the search box says what it searches', async () => {
    const env = await createScriptedCore([]);
    renderWithCore(<GlobalSearch />, { core: env.core, path: '/browse/search' });
    expect(screen.getByPlaceholderText('Search all sources')).toBeInTheDocument();
  });
});

describe('GlobalSearch on the real Core', () => {
  const run = async (sources: ScriptedSource[], query = 'orbit') => {
    const env = await createScriptedCore(sources);
    const view = renderWithCore(<GlobalSearch />, { core: env.core, path: '/browse/search' });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search all sources' }), `${query}{Enter}`);
    return { ...env, ...view };
  };

  it('shows a section per source with the results, and one failing source does not hide the others', async () => {
    await run([src(1, { script: () => titles('Orbit One') }), src(2, { script: () => Promise.reject(new Error('down')) }), src(3, { script: () => titles('Orbit Three') })]);
    const one = await screen.findByRole('region', { name: 'Source 1' });
    expect(within(one).getByRole('link', { name: /Orbit One/ })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Source 3' })).toBeInTheDocument();
    const two = await screen.findByRole('region', { name: 'Source 2' });
    expect(within(two).getByRole('alert')).toHaveTextContent('could not be searched');
  });

  it('a partial result keeps its valid titles and also shows the error', async () => {
    await run([src(1, { script: () => ({ items: [{ key: '/ok', title: 'Valid Title' }, { key: '/bad' }], hasNext: false }) })]);
    const section = await screen.findByRole('region', { name: 'Source 1' });
    expect(await within(section).findByRole('link', { name: /Valid Title/ })).toBeInTheDocument();
    expect(await within(section).findByRole('alert')).toHaveTextContent('could not be searched');
  });

  it('Pinned only searches only pinned sources', async () => {
    const env = await createScriptedCore([src(1), src(2, { pinned: true })]);
    renderWithCore(<GlobalSearch />, { core: env.core, path: '/browse/search' });
    await userEvent.click(screen.getByRole('button', { name: 'Pinned only' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search all sources' }), 'x{Enter}');
    await screen.findByRole('region', { name: 'Source 2' });
    expect(screen.queryByRole('region', { name: 'Source 1' })).toBeNull();
    expect(env.calls.map((c) => c.sourceId)).toEqual([2]);
  });
});
