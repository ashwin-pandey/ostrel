import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Sheet } from './Sheet';

// The grab bar on a sheet promises that dragging it down closes the sheet (the filter sheet and every other one). It used to
// close only on Escape or a tap on the dim background.
const head = () => document.querySelector('.sheet__head') as HTMLElement;
const sheet = () => document.querySelector('.sheet') as HTMLElement;
const drag = (from: number, to: number, el: HTMLElement = head()) => {
  fireEvent.pointerDown(el, { clientY: from, pointerId: 1 });
  fireEvent.pointerMove(el, { clientY: to, pointerId: 1 });
  fireEvent.pointerUp(el, { clientY: to, pointerId: 1 });
};

describe('a sheet closes when its handle is dragged down', () => {
  it('a drag of 120 px closes it', () => {
    const onClose = vi.fn();
    render(<Sheet title="Filter" onClose={onClose}><button>Inside</button></Sheet>);
    drag(100, 220);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a short drag does not close it and the sheet springs back', () => {
    const onClose = vi.fn();
    render(<Sheet title="Filter" onClose={onClose}>x</Sheet>);
    fireEvent.pointerDown(head(), { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(head(), { clientY: 130, pointerId: 1 });
    expect(sheet().style.transform).toBe('translateY(30px)'); // it follows the finger
    fireEvent.pointerUp(head(), { clientY: 130, pointerId: 1 });
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet().style.transform).toBe('');
  });

  it('dragging up, or just tapping the handle, does nothing', () => {
    const onClose = vi.fn();
    render(<Sheet title="Filter" onClose={onClose}>x</Sheet>);
    drag(300, 100);
    fireEvent.pointerDown(head(), { clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(head(), { clientY: 100, pointerId: 1 });
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet().style.transform).toBe('');
  });

  it('dragging inside the content (a scrolling list) never closes it', () => {
    const onClose = vi.fn();
    render(<Sheet title="Filter" onClose={onClose}><ul><li data-testid="row">Row</li></ul></Sheet>);
    drag(100, 300, document.querySelector('li') as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a sheet that cannot be dismissed (work in flight) ignores the drag', () => {
    render(<Sheet title="Saving">x</Sheet>);
    drag(100, 300);
    expect(sheet().style.transform).toBe('');
    expect(document.querySelector('.sheet')).not.toBeNull();
  });
});
