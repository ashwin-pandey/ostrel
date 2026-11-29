import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { createStubCore, type BrowsePage, type GlobalSearchEvent, type Manga } from '@ostrel/core';
import type { FilterDef, FilterValues } from '@ostrel/shared';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformProvider, noPlatform } from '../../platform/Platform';
import { AppRoutes } from '../../shell/AppRoutes';
import { CoreProvider } from '../../shell/CoreProvider';
import { libraryItem, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { GlobalSearch } from './GlobalSearch';
import { SourceCatalogue } from './SourceCatalogue';
import { SourceFilters } from './SourceFilters';

const run = async (container: HTMLElement) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

class FakeObserver {
  static instances: FakeObserver[] = [];
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {
    FakeObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  trigger() {
    this.cb([{ isIntersecting: true }]);
  }
}
beforeEach(() => {
  FakeObserver.instances = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});
afterEach(() => vi.unstubAllGlobals());

const manga = (id: number, o: Partial<Manga & { inLibrary: boolean }> = {}) => ({ ...libraryItem({ id, title: `Series ${id}`, coverUrl: null }), inLibrary: false, ...o }) as BrowsePage['items'][number];
const page = (ids: number[], hasNext = false, o: Record<number, Partial<Manga & { inLibrary: boolean }>> = {}): BrowsePage => ({ items: ids.map((id) => manga(id, o[id])), hasNext });

function renderCatalogue(browse: Record<string, unknown>, path = '/browse/source/70?tab=popular') {
  return renderWithCore(
    <Routes>
      <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
    </Routes>,
    { path, overrides: { browse, sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source' })] } } as never },
  );
}

const sentinelTrigger = () => act(() => FakeObserver.instances.at(-1)!.trigger());

describe('SourceCatalogue', () => {
  it('opens on Popular with the source name and its series', async () => {
    const popular = vi.fn(async () => page([1, 2]));
    renderCatalogue({ popular });
    expect(await screen.findByRole('heading', { name: 'Example Source' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Series 1/ })).toBeInTheDocument();
    expect(popular).toHaveBeenCalledWith(70, 1);
    expect(screen.getByRole('tab', { name: 'Popular' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens on Latest from the address and Latest uses the latest call', async () => {
    const latest = vi.fn(async () => page([3]));
    renderCatalogue({ latest, popular: vi.fn(async () => page([1])) }, '/browse/source/70?tab=latest');
    expect(await screen.findByRole('link', { name: /Series 3/ })).toBeInTheDocument();
    expect(latest).toHaveBeenCalledWith(70, 1);
  });

  it('switching tabs loads that list', async () => {
    const latest = vi.fn(async () => page([3]));
    renderCatalogue({ popular: async () => page([1]), latest });
    await screen.findByRole('link', { name: /Series 1/ });
    await userEvent.click(screen.getByRole('tab', { name: 'Latest' }));
    expect(await screen.findByRole('link', { name: /Series 3/ })).toBeInTheDocument();
  });

  it('dims and labels series that are already in the library', async () => {
    renderCatalogue({ popular: async () => page([1, 2], false, { 2: { inLibrary: true } }) });
    const second = await screen.findByRole('link', { name: /Series 2/ });
    expect(within(second).getByText('In library')).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: /Series 1/ })).queryByText('In library')).toBeNull();
  });

  it('requests the next page once per scroll end', async () => {
    const popular = vi.fn(async (_id: number, p: number) => (p === 1 ? page([1, 2], true) : page([3, 4], false)));
    renderCatalogue({ popular });
    await screen.findByRole('link', { name: /Series 1/ });
    await sentinelTrigger();
    await sentinelTrigger();
    expect(await screen.findByRole('link', { name: /Series 4/ })).toBeInTheDocument();
    expect(popular.mock.calls.filter((c) => c[1] === 2)).toHaveLength(1);
  });

  it('does not ask for more when the source has no next page', async () => {
    const popular = vi.fn(async () => page([1, 2], false));
    renderCatalogue({ popular });
    await screen.findByRole('link', { name: /Series 1/ });
    expect(FakeObserver.instances).toHaveLength(0);
    expect(screen.queryByTestId('end-sentinel')).toBeNull();
    expect(popular).toHaveBeenCalledTimes(1);
  });

  it('searches the source with the typed text and the chosen filters', async () => {
    const search = vi.fn<(id: number, p: number, q: string, f: FilterValues) => Promise<BrowsePage>>(async () => page([9]));
    renderCatalogue({ popular: async () => page([1]), search });
    await screen.findByRole('link', { name: /Series 1/ });
    await userEvent.click(screen.getByRole('button', { name: 'Search this source' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search this source' }), 'lantern{Enter}');
    expect(await screen.findByRole('link', { name: /Series 9/ })).toBeInTheDocument();
    expect(search).toHaveBeenLastCalledWith(70, 1, 'lantern', {});
  });

  it('the Filter tab opens the source filters and Apply searches with them', async () => {
    const defs: FilterDef[] = [{ type: 'select', key: 'status', label: 'Status', options: [{ value: 'any', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }] }];
    const search = vi.fn<(id: number, p: number, q: string, f: FilterValues) => Promise<BrowsePage>>(async () => page([9]));
    renderCatalogue({ popular: async () => page([1]), filters: async () => defs, search });
    await screen.findByRole('link', { name: /Series 1/ });
    await userEvent.click(screen.getByRole('tab', { name: 'Filter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Ongoing' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('link', { name: /Series 9/ })).toBeInTheDocument();
    expect(search).toHaveBeenLastCalledWith(70, 1, '', { status: 'ongoing' });
  });

  it('a source without filters says so instead of opening an empty sheet', async () => {
    renderCatalogue({ popular: async () => page([1]), filters: async () => [] });
    await screen.findByRole('link', { name: /Series 1/ });
    await userEvent.click(screen.getByRole('tab', { name: 'Filter' }));
    expect(await screen.findByText(/does not offer any filters/i)).toBeInTheDocument();
  });

  it('shows a readable error with Retry when the source fails', async () => {
    const popular = vi.fn().mockRejectedValueOnce(Object.assign(new Error('boom https://leak.example.invalid'), { name: 'SourceError' })).mockResolvedValue(page([1]));
    renderCatalogue({ popular });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('leak.example.invalid');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: /Series 1/ })).toBeInTheDocument();
  });

  it('says when the source returned nothing', async () => {
    renderCatalogue({ popular: async () => page([]) });
    expect(await screen.findByText('Nothing here')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { container } = renderCatalogue({ popular: async () => page([1, 2]) });
    await screen.findByRole('link', { name: /Series 1/ });
    expect(await run(container)).toEqual([]);
  });
});

describe('SourceFilters', () => {
  const defs: FilterDef[] = [
    { type: 'select', key: 'status', label: 'Status', options: [{ value: 'any', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }], default: 'any' },
    { type: 'multi', key: 'genres', label: 'Genres', options: [{ value: 'action', label: 'Action' }, { value: 'drama', label: 'Drama' }] },
    { type: 'toggle', key: 'uncensored', label: 'Uncensored only' },
    { type: 'text', key: 'author', label: 'Author' },
  ];
  const noop = () => undefined;

  it('renders every filter type the source defines', () => {
    renderWithCore(<SourceFilters defs={defs} values={{}} onApply={noop} onReset={noop} onClose={noop} />);
    expect(screen.getByRole('radiogroup', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Any' })).toBeChecked();
    expect(screen.getByRole('group', { name: 'Genres' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Action' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('checkbox', { name: 'Uncensored only' })).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Author' })).toHaveValue('');
  });

  it('starts from the values already applied', () => {
    renderWithCore(<SourceFilters defs={defs} values={{ status: 'ongoing', genres: ['drama'], uncensored: true, author: 'Ann' }} onApply={noop} onReset={noop} onClose={noop} />);
    expect(screen.getByRole('radio', { name: 'Ongoing' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Drama' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('checkbox', { name: 'Uncensored only' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Author' })).toHaveValue('Ann');
  });

  it('Apply hands back only what the user set, in the order of the source options', async () => {
    const onApply = vi.fn();
    renderWithCore(<SourceFilters defs={defs} values={{}} onApply={onApply} onReset={noop} onClose={noop} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Ongoing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Drama' }));
    await userEvent.click(screen.getByRole('button', { name: 'Action' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Uncensored only' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Author' }), 'Ann');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ status: 'ongoing', genres: ['action', 'drama'], uncensored: true, author: 'Ann' });
  });

  it('turning a choice back off removes it, and empty text is dropped', async () => {
    const onApply = vi.fn();
    renderWithCore(<SourceFilters defs={defs} values={{ genres: ['drama'], author: 'x' }} onApply={onApply} onReset={noop} onClose={noop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Drama' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Author' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({});
  });

  it('Reset calls onReset', async () => {
    const onReset = vi.fn();
    renderWithCore(<SourceFilters defs={defs} values={{ status: 'ongoing' }} onApply={noop} onReset={onReset} onClose={noop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledOnce();
  });

  const extra: FilterDef[] = [
    { type: 'header', label: 'Advanced' },
    { type: 'separator' },
    { type: 'tristate', key: 'genres', label: 'Genres', options: [{ value: 'action', label: 'Action' }, { value: 'drama', label: 'Drama' }] },
    { type: 'sort', key: 'order', label: 'Order by', options: [{ value: 'title', label: 'Title' }, { value: 'rating', label: 'Rating' }], default: { value: 'title', ascending: true } },
  ];

  it('renders headers and separators as layout only', () => {
    renderWithCore(<SourceFilters defs={extra} values={{}} onApply={noop} onReset={noop} onClose={noop} />);
    expect(screen.getByText('Advanced')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('tristate options cycle from not set to included to excluded and back', async () => {
    const onApply = vi.fn();
    renderWithCore(<SourceFilters defs={extra} values={{}} onApply={onApply} onReset={noop} onClose={noop} />);
    const action = screen.getByRole('button', { name: /^Action/ });
    expect(action).toHaveAccessibleName('Action: not set');
    await userEvent.click(action);
    expect(action).toHaveAccessibleName('Action: included');
    await userEvent.click(screen.getByRole('button', { name: /^Drama/ }));
    await userEvent.click(screen.getByRole('button', { name: /^Drama/ }));
    expect(screen.getByRole('button', { name: /^Drama/ })).toHaveAccessibleName('Drama: excluded');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ genres: { include: ['action'], exclude: ['drama'] } });
    await userEvent.click(screen.getByRole('button', { name: /^Drama/ }));
    expect(screen.getByRole('button', { name: /^Drama/ })).toHaveAccessibleName('Drama: not set');
  });

  it('a sort filter picks a field and a direction, and nothing is sent while it is at its default', async () => {
    const onApply = vi.fn();
    renderWithCore(<SourceFilters defs={extra} values={{}} onApply={onApply} onReset={noop} onClose={noop} />);
    expect(screen.getByRole('radio', { name: 'Title' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenLastCalledWith({});
    await userEvent.click(screen.getByRole('radio', { name: 'Rating' }));
    await userEvent.click(screen.getByRole('button', { name: 'Descending' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenLastCalledWith({ order: { value: 'rating', ascending: false } });
  });

  it('shows source-provided labels as plain text', () => {
    const { container } = renderWithCore(<SourceFilters defs={[{ type: 'toggle', key: 'x', label: '<b>bold</b>' }]} values={{}} onApply={noop} onReset={noop} onClose={noop} />);
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('GlobalSearch', () => {
  const names = { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source' }), sourceInfo({ id: 71, pkgRowId: 8, name: 'Sample Mix' }), sourceInfo({ id: 72, pkgRowId: 9, name: 'Test Archive' })] };
  async function* events(list: GlobalSearchEvent[]) {
    for (const e of list) yield e;
  }
  const ok = (sourceId: number, ids: number[]): GlobalSearchEvent => ({ sourceId, status: 'ok', items: page(ids).items });

  const renderSearch = (globalSearch: unknown) => renderWithCore(<GlobalSearch />, { overrides: { browse: { globalSearch }, sources: names } as never });
  const submit = async (text: string) => {
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search all sources' }), `${text}{Enter}`);
  };

  it('searches every source and groups the results under the source name', async () => {
    const globalSearch = vi.fn(() => events([ok(70, [1, 2, 3]), ok(71, [4])]));
    renderSearch(globalSearch);
    await submit('lantern');
    expect(globalSearch).toHaveBeenCalledWith('lantern', { pinnedOnly: false });
    const first = await screen.findByRole('region', { name: 'Example Source' });
    expect(within(first).getAllByRole('link')).toHaveLength(3);
    expect(within(first).getByText('3 results')).toBeInTheDocument();
    expect(within(await screen.findByRole('region', { name: 'Sample Mix' })).getByText('1 result')).toBeInTheDocument();
  });

  it('a failing source shows its own error and the others still show results', async () => {
    renderSearch(() => events([ok(70, [1]), { sourceId: 72, status: 'error', message: 'timeout https://leak.example.invalid' }]));
    await submit('x');
    const failed = await screen.findByRole('region', { name: 'Test Archive' });
    expect(within(failed).getByRole('alert')).toHaveTextContent(/could not be searched/i);
    expect(failed.textContent).not.toContain('leak.example.invalid');
    expect(within(screen.getByRole('region', { name: 'Example Source' })).getAllByRole('link')).toHaveLength(1);
  });

  it('a source with no matches says so', async () => {
    renderSearch(() => events([ok(70, [])]));
    await submit('x');
    expect(within(await screen.findByRole('region', { name: 'Example Source' })).getByText('No results')).toBeInTheDocument();
  });

  it('Pinned only searches again with that option', async () => {
    const globalSearch = vi.fn(() => events([ok(70, [1])]));
    renderSearch(globalSearch);
    await submit('lantern');
    await userEvent.click(screen.getByRole('button', { name: 'Pinned only' }));
    await waitFor(() => expect(globalSearch).toHaveBeenLastCalledWith('lantern', { pinnedOnly: true }));
    expect(screen.getByRole('button', { name: 'Pinned only' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not search an empty query', async () => {
    const globalSearch = vi.fn(() => events([]));
    renderSearch(globalSearch);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search all sources' }), '   {Enter}');
    expect(globalSearch).not.toHaveBeenCalled();
  });

  it('stops the search when the screen is left', async () => {
    const ret = vi.fn(async () => ({ done: true as const, value: undefined }));
    const never = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined), return: ret }) };
    const { unmount } = renderSearch(() => never);
    await submit('x');
    unmount();
    await waitFor(() => expect(ret).toHaveBeenCalled());
  });

  it('a search that fails as a whole shows a readable error', async () => {
    renderSearch(() => {
      throw new Error('not built');
    });
    await submit('x');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { container } = renderSearch(() => events([ok(70, [1])]));
    await submit('x');
    await screen.findByRole('region', { name: 'Example Source' });
    expect(await run(container)).toEqual([]);
  });
});

describe('Browse entry points', () => {
  const renderApp = (path: string, sources = [sourceInfo(), sourceInfo({ id: 71, pkgRowId: 8, name: 'Demo Catalogue', lang: 'es' })]) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <CoreProvider core={createStubCore({ sources: { listSources: async () => sources, checkUpdates: async () => [] } })}>
          <PlatformProvider platform={noPlatform}>
            <AppRoutes />
          </PlatformProvider>
        </CoreProvider>
      </MemoryRouter>,
    );

  it('each installed source has Latest and Popular buttons that open its catalogue', async () => {
    renderApp('/browse');
    const row = (await screen.findByText('Example Source')).closest('li')!;
    expect(within(row).getByRole('link', { name: 'Popular of Example Source' })).toHaveAttribute('href', '/browse/source/70?tab=popular');
    expect(within(row).getByRole('link', { name: 'Latest of Example Source' })).toHaveAttribute('href', '/browse/source/70?tab=latest');
    expect(within(row).getByRole('link', { name: 'Open Example Source' })).toHaveAttribute('href', '/browse/source/70?tab=popular');
  });

  it('sources are grouped under their language', async () => {
    renderApp('/browse');
    expect(await screen.findByRole('heading', { name: 'English' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Spanish' })).toBeInTheDocument();
  });

  it('a disabled source has no Latest or Popular button', async () => {
    renderApp('/browse', [sourceInfo({ enabled: false })]);
    await screen.findByText('Example Source');
    expect(screen.queryByRole('link', { name: 'Popular' })).toBeNull();
  });

  it('the Browse header links to the global search', async () => {
    renderApp('/browse');
    expect(await screen.findByRole('link', { name: 'Search all sources' })).toHaveAttribute('href', '/browse/search');
  });
});
