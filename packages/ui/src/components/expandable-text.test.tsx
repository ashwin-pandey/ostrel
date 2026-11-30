import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExpandableText } from './ExpandableText';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (document as { fonts?: unknown }).fonts;
});

/**
 * jsdom has no layout, so the measurement is faked the way a browser behaves: a clamped element is `visible` pixels tall with
 * `full` pixels of text behind it, an element that is not clamped shows all of it.
 */
function layout(state: { full: number; visible: number }) {
  const clamped = (el: HTMLElement) => el.classList.contains('expandable__text--clamped');
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return state.full;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return clamped(this) ? state.visible : state.full;
  });
}
const paragraph = (c: HTMLElement) => c.querySelector('.expandable__text') as HTMLElement;

describe('ExpandableText', () => {
  it('a text that fits has no button', () => {
    layout({ full: 60, visible: 60 });
    render(<ExpandableText text="A short text." />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a text that is really cut off has a Read more button, as a sibling after the text and never inside it', () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." className="detail__desc" />);
    const text = paragraph(container);
    const button = screen.getByRole('button', { name: 'Read more' });
    expect(text.contains(button)).toBe(false); // inside a clamped box it is cut off with the hidden text
    expect(text.nextElementSibling).toBe(button);
    expect(text).toHaveClass('detail__desc');
    expect(text).toHaveClass('expandable__text--clamped');
  });

  it('is a real button with aria-expanded and aria-controls pointing at the text', () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." />);
    const button = screen.getByRole('button', { name: 'Read more' });
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button.getAttribute('aria-controls')).toBe(paragraph(container).id);
    expect(paragraph(container).id).not.toBe('');
  });

  it('expands in place and collapses again, and the focus stays on the button', async () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." />);
    const button = screen.getByRole('button', { name: 'Read more' });
    await userEvent.click(button);
    expect(paragraph(container)).not.toHaveClass('expandable__text--clamped');
    const less = screen.getByRole('button', { name: 'Show less' });
    expect(less).toBe(button); // the same element: nothing is replaced, so the focus stays
    expect(less).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(less);
    await userEvent.click(less);
    expect(paragraph(container)).toHaveClass('expandable__text--clamped');
    expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(button);
  });

  it('keeps the text in one place in the reading order, text first and then the button', () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." />);
    const root = container.querySelector('.expandable') as HTMLElement;
    expect([...root.children].map((c) => c.tagName)).toEqual(['P', 'BUTTON']);
  });

  it('keeps line breaks and shows links as plain text', () => {
    layout({ full: 120, visible: 60 });
    const text = 'First line.\n\nSecond line https://example.invalid/read-me';
    const { container } = render(<ExpandableText text={text} />);
    expect(paragraph(container).textContent).toBe(text);
    expect(container.querySelector('a')).toBeNull();
    expect(rule('.expandable__text')).toMatch(/white-space:\s*pre-line/);
  });

  it('measures again when the window is resized: the button comes and goes', () => {
    const state = { full: 120, visible: 60 };
    layout(state);
    render(<ExpandableText text="A long text." />);
    expect(screen.getByRole('button', { name: 'Read more' })).toBeInTheDocument();
    state.full = 60;
    act(() => void fireEvent(window, new Event('resize')));
    expect(screen.queryByRole('button')).toBeNull();
    state.full = 120;
    act(() => void fireEvent(window, new Event('resize')));
    expect(screen.getByRole('button', { name: 'Read more' })).toBeInTheDocument();
  });

  it('uses a ResizeObserver when there is one, and lets go of it when it goes away', () => {
    const state = { full: 120, visible: 60 };
    layout(state);
    const callbacks: (() => void)[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} disconnect = disconnect; });
    const { unmount } = render(<ExpandableText text="A long text." />);
    state.full = 60;
    act(() => callbacks.forEach((cb) => cb()));
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it('measures again when the fonts finish loading', () => {
    const state = { full: 60, visible: 60 };
    layout(state);
    const fonts = new EventTarget();
    Object.defineProperty(document, 'fonts', { value: Object.assign(fonts, { ready: Promise.resolve() }), configurable: true });
    render(<ExpandableText text="A long text." />);
    expect(screen.queryByRole('button')).toBeNull();
    state.full = 120;
    act(() => void fonts.dispatchEvent(new Event('loadingdone')));
    expect(screen.getByRole('button', { name: 'Read more' })).toBeInTheDocument();
  });

  it('an expanded text keeps its Show less button even though nothing is cut off any more', async () => {
    layout({ full: 120, visible: 60 });
    render(<ExpandableText text="A long text." />);
    await userEvent.click(screen.getByRole('button', { name: 'Read more' }));
    act(() => void fireEvent(window, new Event('resize')));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it('takes the number of lines and the labels as options', () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." lines={5} moreLabel="More" lessLabel="Less" />);
    expect(paragraph(container).style.getPropertyValue('--expandable-lines')).toBe('5');
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('can start expanded', () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." defaultExpanded />);
    expect(paragraph(container)).not.toHaveClass('expandable__text--clamped');
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('has no accessibility violations, collapsed or expanded', async () => {
    layout({ full: 120, visible: 60 });
    const { container } = render(<ExpandableText text="A long text." />);
    const run = async () => (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);
    expect(await run()).toEqual([]);
    await userEvent.click(screen.getByRole('button'));
    expect(await run()).toEqual([]);
  });
});

// Expanding reflows cleanly and animates nothing, so there is nothing to switch off for people who ask for less motion; the
// rules say so, and a later animation has to live under `prefers-reduced-motion: no-preference`.
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../theme');
const css = readdirSync(dir).filter((n) => n.endsWith('.css')).map((n) => readFileSync(resolve(dir, n), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
function rule(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');
}

describe('the look of ExpandableText', () => {
  it('clamps to the chosen number of lines and shows everything when expanded', () => {
    const r = rule('.expandable__text--clamped');
    expect(r).toMatch(/-webkit-line-clamp:\s*var\(--expandable-lines,\s*3\)/);
    expect(r).toMatch(/overflow:\s*hidden/);
    expect(rule('.expandable__text')).not.toMatch(/overflow:\s*hidden/);
  });
  it('animates nothing outside a no-preference media query', () => {
    expect(rule('.expandable__text')).not.toMatch(/transition|animation/);
    expect(rule('.expandable__text--clamped')).not.toMatch(/transition|animation/);
    expect(rule('.expandable__toggle')).not.toMatch(/transition|animation/);
  });
  it('the button is a 44px touch target', () => {
    expect(Number(/min-height:\s*(\d+)px/.exec(rule('.expandable__toggle'))?.[1])).toBeGreaterThanOrEqual(44);
  });
});
