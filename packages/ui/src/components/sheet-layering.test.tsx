import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LibraryFilterSheet } from '../screens/library/LibraryFilterSheet';
import { AppShell } from '../shell/AppShell';
import { renderWithCore } from '../testing/test-utils';
import { Sheet } from './Sheet';

// A sheet must sit above the floating tab bar, with its buttons fully visible. WebKit gives a scroller its own
// stacking context in some cases, which traps a sheet rendered inside it underneath the tab bar; so a sheet is rendered
// at the document root, outside the shell, and ordered by z-index tokens.
const css = (f: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../theme', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (src: string, selector: string) => [...src.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join('');
const tokens = css('tokens.css');
const token = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)`).exec(tokens)?.[1]);

describe('a sheet is rendered at the document root', () => {
  it('outside the component that opened it, as a direct child of the body', () => {
    const { container } = render(
      <Sheet title="Filter" onClose={() => undefined}>
        <button type="button">Apply</button>
      </Sheet>,
    );
    expect(container.querySelector('.sheet')).toBeNull();
    const backdrop = document.body.querySelector(':scope > .sheet-backdrop');
    expect(backdrop).not.toBeNull();
    expect(backdrop!.querySelector('[role="dialog"]')).toHaveAccessibleName('Filter');
  });

  it('is removed from the body when it closes', () => {
    const { unmount } = render(<Sheet title="Filter">x</Sheet>);
    expect(document.body.querySelector('.sheet-backdrop')).not.toBeNull();
    unmount();
    expect(document.body.querySelector('.sheet-backdrop')).toBeNull();
  });

  it('a real sheet opened inside the app shell is not inside the shell, so the tab bar cannot cover its buttons', async () => {
    const view = renderWithCore(
      <Routes>
        <Route element={<AppShell />}>
          <Route
            path="/"
            element={<LibraryFilterSheet filters={{}} sort="alpha" direction="asc" columns={3} languages={[]} selectedLanguages={[]} onFilters={vi.fn()} onSort={vi.fn()} onDirection={vi.fn()} onColumns={vi.fn()} onLanguages={vi.fn()} onClose={vi.fn()} />}
          />
        </Route>
      </Routes>,
    );
    const done = await screen.findByRole('button', { name: 'Done' });
    expect(done.closest('.app-shell')).toBeNull();
    expect(done.closest('.sheet-backdrop')?.parentElement).toBe(document.body);
    expect(view.container.querySelector('.tabbar')).not.toBeNull();
  });

  it('Escape and a tap on the backdrop still close it', async () => {
    const onClose = vi.fn();
    render(<Sheet title="Filter" onClose={onClose}>x</Sheet>);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(document.body.querySelector('.sheet-backdrop') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('stacking order', () => {
  const shell = css('shell.css');
  const detail = css('detail.css');
  const reader = css('reader.css');
  const components = css('components.css');

  it('sheets sit above the tab bar, the selection bar and the reader, by tokens', () => {
    const sheet = token('--z-sheet');
    expect(sheet).toBeGreaterThan(token('--z-reader'));
    expect(token('--z-reader')).toBeGreaterThan(token('--z-actbar'));
    expect(token('--z-actbar')).toBeGreaterThan(token('--z-tabbar'));
    expect(rule(components, '.sheet-backdrop')).toMatch(/z-index:\s*var\(--z-sheet\)/);
    expect(rule(shell, '.tabbar')).toMatch(/z-index:\s*var\(--z-tabbar\)/);
    expect(rule(detail, '.actbar')).toMatch(/z-index:\s*var\(--z-actbar\)/);
    expect(rule(reader, '.reader')).toMatch(/z-index:\s*var\(--z-reader\)/);
  });

  it('the sheet keeps its buttons clear of the home indicator and fits the screen', () => {
    const r = rule(components, '.sheet');
    expect(r).toMatch(/padding:[^;]*env\(safe-area-inset-bottom\)/);
    expect(r).toMatch(/max-height:\s*(88|90)d?vh|max-height:\s*88%/);
    expect(r).toMatch(/overflow-y:\s*auto/);
  });

  it('the shell scroller does not create its own stacking context through -webkit-overflow-scrolling', () => {
    expect(rule(shell, '.app-shell__body')).not.toMatch(/-webkit-overflow-scrolling/);
  });
});
