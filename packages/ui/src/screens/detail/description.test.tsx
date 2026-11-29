import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chapter, manga, renderWithCore } from '../../testing/test-utils';
import { MangaDetail } from './MangaDetail';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function layout(full: number, visible: number) {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return full;
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('expandable__text--clamped') ? visible : full;
  });
}
const render = (description: string) =>
  renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    { path: '/manga/1', overrides: { manga: { get: async () => ({ manga: manga({ id: 1, description }), chapters: [chapter({ mangaId: 1 })] }), url: async () => null } } as never },
  );

describe('the description of a series', () => {
  it('shows the Read more button outside the clamped text, where it can be seen, and reads the whole text when expanded', async () => {
    layout(200, 60);
    const text = 'A long description. '.repeat(20);
    render(text);
    const button = await screen.findByRole('button', { name: 'Read more' });
    const desc = document.querySelector('.detail__desc') as HTMLElement;
    expect(desc.contains(button)).toBe(false);
    expect(desc).toHaveClass('expandable__text--clamped');
    await userEvent.click(button);
    expect(desc).not.toHaveClass('expandable__text--clamped');
    expect(within(desc).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it('decides by measuring: a long text that fits has no button', async () => {
    layout(60, 60);
    render('x'.repeat(400));
    await screen.findByText(/x{20}/);
    expect(screen.queryByRole('button', { name: 'Read more' })).toBeNull();
  });

  it('decides by measuring: a short text with line breaks that is cut off has one', async () => {
    layout(120, 60);
    render('One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.');
    expect(await screen.findByRole('button', { name: 'Read more' })).toBeInTheDocument();
  });

  it('no description, no text and no button', async () => {
    layout(0, 0);
    render('');
    await screen.findByText(/Orbit Garden|chapter/i).catch(() => undefined);
    expect(document.querySelector('.detail__desc')).toBeNull();
  });
});
