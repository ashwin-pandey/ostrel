import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import { describe, expect, it } from 'vitest';
import { pkgRow, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourcesList } from './SourcesList';

const where = () => screen.getByTestId('where').textContent;
function Probe() {
  const l = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{`${l.pathname}${l.search}`}</output>
      <button type="button" onClick={() => navigate(-1)}>
        history back
      </button>
    </>
  );
}

function render(sources = [sourceInfo({ id: 70, name: 'Example Source' })], extra: Record<string, unknown> = {}) {
  return renderWithCore(
    <>
      <Probe />
      <Routes>
        <Route path="/browse" element={<SourcesList />} />
        <Route path="/browse/source/:sourceId" element={<p>catalogue</p>} />
      </Routes>
    </>,
    { path: ['/start', '/browse'], overrides: { sources: { listSources: async () => sources, checkUpdates: async () => [], list: async () => [pkgRow()] }, ...extra } as never },
  );
}

describe('a row of the installed sources list', () => {
  it('opens the default catalogue (Popular) when the name is tapped', async () => {
    render();
    await userEvent.click(await screen.findByText('Example Source'));
    expect(where()).toBe('/browse/source/70?tab=popular');
  });

  it('opens it when the tile or the language line is tapped too: the whole row is the target', async () => {
    render();
    const main = await screen.findByRole('link', { name: 'Open Example Source' });
    await userEvent.click(main.querySelector('.tile') as HTMLElement);
    expect(where()).toBe('/browse/source/70?tab=popular');
  });

  it('has one primary link named after the source, and the shortcuts are separate controls beside it', async () => {
    render();
    const main = await screen.findByRole('link', { name: 'Open Example Source' });
    const row = main.closest('li')!;
    expect(within(row).getAllByRole('link')).toHaveLength(3);
    expect(main.querySelector('a, button')).toBeNull(); // nothing interactive nested inside the primary link
    expect(main.contains(within(row).getByRole('link', { name: 'Latest of Example Source' }))).toBe(false);
    expect(main.contains(within(row).getByRole('link', { name: 'Popular of Example Source' }))).toBe(false);
  });

  it('Latest and Popular shortcuts go to their tab with one navigation: one Back returns to the list', async () => {
    render();
    await userEvent.click(await screen.findByRole('link', { name: 'Latest of Example Source' }));
    expect(where()).toBe('/browse/source/70?tab=latest');
    await userEvent.click(screen.getByRole('button', { name: 'history back' }));
    expect(where()).toBe('/browse');
    await userEvent.click(await screen.findByRole('link', { name: 'Popular of Example Source' }));
    expect(where()).toBe('/browse/source/70?tab=popular');
    await userEvent.click(screen.getByRole('button', { name: 'history back' }));
    expect(where()).toBe('/browse');
  });

  it('tab order is the primary link, then Latest, then Popular', async () => {
    render();
    await screen.findByRole('link', { name: 'Open Example Source' });
    await userEvent.tab();
    // The probe's own button is first in the document.
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Open Example Source' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Latest of Example Source' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Popular of Example Source' })).toHaveFocus();
  });

  it('a disabled source is not a link and has no shortcuts', async () => {
    render([sourceInfo({ id: 70, name: 'Example Source', enabled: false })]);
    await screen.findByText('Example Source');
    expect(screen.queryByRole('link', { name: /Example Source/ })).toBeNull();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
  });

  it('keeps a Review button for an update, beside the link and not inside it', async () => {
    render([sourceInfo({ id: 70, name: 'Example Source', pkgRowId: 7 })], { sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source', pkgRowId: 7 })], checkUpdates: async () => [{ pkgRowId: 7, pkgId: 'com.example.one', name: 'Example Source', from: 1, to: 2, requiresReapproval: false }], list: async () => [pkgRow()] } });
    const review = await screen.findByRole('button', { name: 'Review update of Example Source' });
    expect(screen.getByRole('link', { name: 'Open Example Source' }).contains(review)).toBe(false);
  });
});

// jsdom has no layout, so the rules that keep a row from overlapping at 375 and 430 px are pinned in the CSS.
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../theme/components.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join('');

describe('source row layout rules', () => {
  it('the row may wrap, and its text block can shrink instead of pushing controls out', () => {
    expect(rule('.row--source')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.row__main')).toMatch(/min-width:\s*0/);
    expect(rule('.row__main')).toMatch(/flex:\s*1 1/);
  });

  it('a long name is cut with an ellipsis on one line', () => {
    const r = rule('.row--source .t');
    expect(r).toMatch(/white-space:\s*nowrap/);
    expect(r).toMatch(/text-overflow:\s*ellipsis/);
    expect(r).toMatch(/overflow:\s*hidden/);
  });

  it('chips wrap under the name instead of sitting in the row', () => {
    expect(rule('.row__chips')).toMatch(/flex-wrap:\s*wrap/);
  });

  it('the action buttons keep their size and are at least 44px tall', () => {
    expect(rule('.row__actions')).toMatch(/flex:\s*none/);
    expect(rule('.btn--touch')).toMatch(/min-height:\s*44px/);
  });
});
