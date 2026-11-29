import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PullToRefresh } from './PullToRefresh';

const touch = (y: number, x = 0) => ({ touches: [{ clientX: x, clientY: y }] });

function setup(onRefresh: () => Promise<unknown> | void) {
  const view = render(
    <div data-scroll-root data-testid="root">
      <PullToRefresh onRefresh={onRefresh}>
        <p>list</p>
      </PullToRefresh>
    </div>,
  );
  const root = screen.getByTestId('root');
  /** A drag from y0 to y1 (finger distance), released unless `hold`. Returns whether the last move was cancelled. */
  const drag = (to: number, opts: { from?: number; hold?: boolean; dx?: number } = {}) => {
    fireEvent.touchStart(root, touch(opts.from ?? 0));
    const notCancelled = fireEvent.touchMove(root, touch((opts.from ?? 0) + to, opts.dx ?? 0));
    if (!opts.hold) fireEvent.touchEnd(root);
    return !notCancelled;
  };
  return { ...view, root, drag };
}

describe('PullToRefresh', () => {
  it('pulling down past the threshold from the top refreshes once and shows a busy indicator until it is done', async () => {
    let finish: () => void = () => undefined;
    const onRefresh = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const { drag } = setup(onRefresh);
    drag(200);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Refreshing…')).toBeInTheDocument();
    act(() => finish());
    await waitFor(() => expect(screen.queryByText('Refreshing…')).toBeNull());
  });

  it('shows the pull progress: Pull to refresh, then Release to refresh once past the threshold', () => {
    const { drag } = setup(vi.fn());
    drag(60, { hold: true });
    expect(screen.getByText('Pull to refresh')).toBeInTheDocument();
    drag(260, { hold: true });
    expect(screen.getByText('Release to refresh')).toBeInTheDocument();
  });

  it('a short pull springs back without refreshing', () => {
    const onRefresh = vi.fn();
    const { drag } = setup(onRefresh);
    drag(40);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.queryByText('Pull to refresh')).toBeNull();
  });

  it('does nothing when the list is already scrolled', () => {
    const onRefresh = vi.fn();
    const { drag, root } = setup(onRefresh);
    root.scrollTop = 120;
    drag(300);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('a mostly horizontal drag is left alone', () => {
    const onRefresh = vi.fn();
    const { drag } = setup(onRefresh);
    drag(120, { dx: 400 });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('takes over the gesture while pulling, so the web view does not rubber-band', () => {
    const { drag } = setup(vi.fn());
    expect(drag(100, { hold: true })).toBe(true);
  });

  it('pulling up is never taken over', () => {
    const { drag } = setup(vi.fn());
    expect(drag(-100, { hold: true })).toBe(false);
  });

  it('a second pull while refreshing does not start another refresh', async () => {
    let finish: () => void = () => undefined;
    const onRefresh = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const { drag } = setup(onRefresh);
    drag(200);
    await screen.findByText('Refreshing…');
    drag(200);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    act(() => finish());
    await waitFor(() => expect(screen.queryByText('Refreshing…')).toBeNull());
  });

  it('a refresh that fails does not leave it stuck', async () => {
    const onRefresh = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const { drag } = setup(onRefresh);
    drag(200);
    await waitFor(() => expect(screen.queryByText('Refreshing…')).toBeNull());
    drag(200);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('a cancelled touch does not refresh', () => {
    const onRefresh = vi.fn();
    const { root } = setup(onRefresh);
    fireEvent.touchStart(root, touch(0));
    fireEvent.touchMove(root, touch(300));
    fireEvent.touchCancel(root);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.queryByText('Release to refresh')).toBeNull();
  });

  it('ignores touches that start inside an open sheet', () => {
    const onRefresh = vi.fn();
    const { root } = setup(onRefresh);
    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    root.appendChild(backdrop);
    fireEvent.touchStart(backdrop, touch(0));
    fireEvent.touchMove(backdrop, touch(300));
    fireEvent.touchEnd(backdrop);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('stops listening when it unmounts', () => {
    const onRefresh = vi.fn();
    const { root, unmount } = setup(onRefresh);
    unmount();
    fireEvent.touchStart(root, touch(0));
    fireEvent.touchMove(root, touch(300));
    fireEvent.touchEnd(root);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('without a shell it listens on its own wrapper', () => {
    const onRefresh = vi.fn();
    render(
      <PullToRefresh onRefresh={onRefresh}>
        <p data-testid="inner">list</p>
      </PullToRefresh>,
    );
    const wrap = screen.getByTestId('inner').parentElement!;
    fireEvent.touchStart(wrap, touch(0));
    fireEvent.touchMove(wrap, touch(300));
    fireEvent.touchEnd(wrap);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('PullToRefresh styles', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../theme/components.css'), 'utf8');
  it('has no movement transition when the user prefers reduced motion', () => {
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)?.join('\n') ?? '';
    expect(reduced).toMatch(/\.ptr__indicator[\s\S]*transition:\s*none/);
  });
});
