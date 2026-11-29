import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ScreenBar } from '../components/ScreenBar';
import { AppShell } from '../shell/AppShell';
import { renderWithCore } from '../testing/test-utils';

// jsdom has no layout, so these tests pin the rules that make the app scroll the way a native app does: the document
// never scrolls (it cannot rubber-band the top bar and the tab bar away), exactly one container scrolls, and the top
// bar of a pushed screen stays at its top edge.
const dir = dirname(fileURLToPath(import.meta.url));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const shell = strip(readFileSync(resolve(dir, 'shell.css'), 'utf8'));
const components = strip(readFileSync(resolve(dir, 'components.css'), 'utf8'));

/** The declarations of every rule whose selector list contains `selector` exactly, joined. */
function rule(css: string, selector: string): string {
  let out = '';
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1]!.split(',').map((s) => s.trim()).includes(selector)) out += m[2];
  }
  return out;
}

describe('the document does not scroll', () => {
  it('html and body are locked: no overflow, no overscroll bounce', () => {
    for (const sel of ['html', 'body']) {
      expect(rule(shell, sel), sel).toMatch(/overflow:\s*hidden/);
      expect(rule(shell, sel), sel).toMatch(/overscroll-behavior:\s*none/);
    }
  });

  it('the shell is pinned to the viewport edges instead of a percentage height', () => {
    const r = rule(shell, '.app-shell');
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/inset:\s*0/);
    expect(r).toMatch(/overflow:\s*hidden/);
  });
});

describe('one container scrolls', () => {
  it('the shell body scrolls vertically, keeps its bounce to itself and has no top padding that scrolls away', () => {
    const r = rule(shell, '.app-shell__body');
    expect(r).toMatch(/overflow-y:\s*auto/);
    expect(r).toMatch(/overscroll-behavior(-y)?:\s*contain/);
    expect(r).not.toMatch(/padding-top/);
  });

  it('the status-bar inset is on the shell, outside the scroller, so content never scrolls under the clock', () => {
    expect(rule(shell, '.app-shell')).toMatch(/padding-top:\s*env\(safe-area-inset-top\)/);
  });

  it('the tab bar is not inside the scroll container, so it cannot scroll with the content', () => {
    renderWithCore(
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<main>content</main>} />
        </Route>
      </Routes>,
    );
    const root = document.querySelector('[data-scroll-root]')!;
    expect(root.className).toContain('app-shell__body');
    expect(root.contains(screen.getByText('content'))).toBe(true);
    const nav = screen.getByRole('navigation');
    expect(root.contains(nav)).toBe(false);
    expect(nav.closest('.app-shell')).not.toBeNull();
    expect(root.parentElement).toBe(nav.closest('.app-shell'));
  });
});

describe('the top bar of a pushed screen', () => {
  it('stays at the top edge of the scroll container', () => {
    const r = rule(components, '.bar');
    expect(r).toMatch(/position:\s*sticky/);
    expect(r).toMatch(/top:\s*0/);
    expect(r).toMatch(/z-index:\s*\d+/);
    expect(r).toMatch(/background:\s*var\(--bg-page\)/);
  });

  it('is rendered by every pushed screen through ScreenBar as a header', () => {
    renderWithCore(<ScreenBar title="Demo repository" back={{ to: '/', label: 'Back' }} />);
    expect(screen.getByRole('banner')).toHaveClass('bar');
  });
});
