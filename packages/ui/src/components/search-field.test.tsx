import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { SearchField } from './SearchField';

afterEach(cleanup);

function Host({ initial = '', placeholder, autoFocus }: { initial?: string; placeholder?: string; autoFocus?: boolean }) {
  const [text, setText] = useState(initial);
  return <SearchField label="Search library" value={text} onChange={setText} {...(placeholder ? { placeholder } : {})} {...(autoFocus ? { autoFocus } : {})} />;
}

describe('SearchField', () => {
  it('is a searchbox with an accessible name and a visible placeholder that names what is searched', () => {
    render(<Host />);
    const box = screen.getByRole('searchbox', { name: 'Search library' });
    expect(box).toHaveAttribute('placeholder', 'Search library');
  });

  it('can say it in other words than the accessible name', () => {
    render(<Host placeholder="Title or author" />);
    expect(screen.getByRole('searchbox', { name: 'Search library' })).toHaveAttribute('placeholder', 'Title or author');
  });

  it('has a search icon inside, hidden from assistive technology', () => {
    const { container } = render(<Host />);
    const icon = container.querySelector('.search-field__icon');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('hands the typed text to onChange', async () => {
    render(<Host />);
    await userEvent.type(screen.getByRole('searchbox'), 'orbit');
    expect(screen.getByRole('searchbox')).toHaveValue('orbit');
  });

  it('shows a Clear search button only while there is text; it empties the box and keeps the focus there', async () => {
    render(<Host />);
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    await userEvent.type(screen.getByRole('searchbox'), 'orbit');
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('takes the focus when asked to', () => {
    render(<Host autoFocus />);
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });
});

// jsdom has no layout, so the look is pinned in the rules: it must read as a field, not as an unlabeled grey box.
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../theme');
const css = readdirSync(dir).filter((n) => n.endsWith('.css')).map((n) => readFileSync(resolve(dir, n), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');

describe('the SearchField look', () => {
  it('has a visible one pixel border from the border token, never transparent', () => {
    const r = rule('.search');
    expect(r).toMatch(/border:\s*1px solid var\(--border-1\)/);
    expect(r).not.toMatch(/transparent/);
  });
  it('is at least 44px tall with a 16px font, so there is no focus zoom, on a white background', () => {
    const r = rule('.search');
    expect(Number(/height:\s*(\d+)px/.exec(r)?.[1])).toBeGreaterThanOrEqual(44);
    expect(r).toMatch(/font-size:\s*16px/);
    expect(r).toMatch(/background:\s*#fff/);
    expect(r).not.toMatch(/--ink-100/);
  });
  it('keeps the width and margins of the other fields', () => {
    expect(rule('.search-field')).toMatch(/margin:\s*0 16px 12px/);
    expect(rule('.search-field')).toMatch(/width:\s*calc\(100% - 32px\)/);
  });
  it('leaves room inside for the icon and the clear button, and hides the browser own clear button', () => {
    expect(rule('.search')).toMatch(/padding:\s*0 44px 0 40px/);
    expect(css).toMatch(/\.search::-webkit-search-cancel-button\s*\{[^}]*display:\s*none/);
  });
  it('shows the focus ring on focus', () => {
    expect(rule('.search:focus')).toMatch(/border-color:\s*var\(--focus-ring\)/);
    expect(rule('.search:focus')).toMatch(/box-shadow:\s*var\(--shadow-glow-brand\)/);
  });
  it('the clear button is a 44px touch target', () => {
    const r = rule('.search-field__clear');
    expect(Number(/width:\s*(\d+)px/.exec(r)?.[1])).toBeGreaterThanOrEqual(44);
    expect(Number(/height:\s*(\d+)px/.exec(r)?.[1])).toBeGreaterThanOrEqual(44);
  });
});
