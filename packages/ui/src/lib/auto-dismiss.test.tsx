import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoDismiss } from './auto-dismiss';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useAutoDismiss', () => {
  it('calls dismiss about three seconds after the notice appears, and not before', () => {
    const dismiss = vi.fn();
    renderHook(() => useAutoDismiss(true, dismiss));
    act(() => void vi.advanceTimersByTime(2_999));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('does nothing while there is no notice', () => {
    const dismiss = vi.fn();
    renderHook(() => useAutoDismiss(false, dismiss));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('clears the timer when the notice goes away first (a new refresh starts) and starts over for the next one', () => {
    const dismiss = vi.fn();
    const { rerender } = renderHook(({ on }) => useAutoDismiss(on, dismiss), { initialProps: { on: true } });
    act(() => void vi.advanceTimersByTime(2_000));
    rerender({ on: false });
    act(() => void vi.advanceTimersByTime(5_000));
    expect(dismiss).not.toHaveBeenCalled();
    rerender({ on: true });
    act(() => void vi.advanceTimersByTime(2_999));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('clears the timer on unmount', () => {
    const dismiss = vi.fn();
    const { unmount } = renderHook(() => useAutoDismiss(true, dismiss));
    unmount();
    act(() => void vi.advanceTimersByTime(10_000));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('calls the latest dismiss, not the one from when the timer started', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ d }) => useAutoDismiss(true, d), { initialProps: { d: first } });
    rerender({ d: second });
    act(() => void vi.advanceTimersByTime(3_000));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
