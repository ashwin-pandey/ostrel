import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { manyItems, renderWithCore } from '../testing/test-utils';
import { Cover, type CoverItem } from './Cover';
import { CoverGrid } from './CoverGrid';

const item = (o: Partial<CoverItem> = {}): CoverItem => ({ id: 1, sourceId: 70, title: 'Orbit Garden', coverUrl: 'https://example.invalid/c.jpg', ...o });

describe('Cover', () => {
  it('shows the letter tile first, then the image once core has loaded it', async () => {
    const load = vi.fn(async () => ({ path: 'cache/images/abc', mime: 'image/jpeg' as const, size: 10 }));
    const { container } = renderWithCore(<Cover item={item()} />, { overrides: { images: { load } }, platform: { fileUrl: (p) => `app://file/${p}` } });
    expect(screen.getByText('O')).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    expect(container.querySelector('img')).toHaveAttribute('src', 'app://file/cache/images/abc');
    expect(load).toHaveBeenCalledWith({ sourceId: 70, url: 'https://example.invalid/c.jpg' }, expect.anything());
  });

  it('keeps the placeholder tile when the cover cannot be loaded', async () => {
    const { container } = renderWithCore(<Cover item={item()} />, { overrides: { images: { load: async () => Promise.reject(new Error('offline')) } } });
    await waitFor(() => expect(container.querySelector('img')).toBeNull());
    expect(screen.getByText('O')).toBeInTheDocument();
  });

  it('falls back to the placeholder when the image element fails', async () => {
    const { container } = renderWithCore(<Cover item={item()} />, { overrides: { images: { load: async () => ({ path: 'p', mime: 'image/png' as const, size: 1 }) } } });
    const img = await waitFor(() => {
      const el = container.querySelector('img');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.error(img);
    await waitFor(() => expect(container.querySelector('img')).toBeNull());
    expect(screen.getByText('O')).toBeInTheDocument();
  });

  it('asks for no image when the series has no cover', () => {
    const load = vi.fn();
    renderWithCore(<Cover item={item({ coverUrl: null })} />, { overrides: { images: { load } } });
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByText('O')).toBeInTheDocument();
  });

  it('shows unread, downloaded and language badges', () => {
    renderWithCore(<Cover item={item({ unread: 12, downloaded: true, lang: 'en', coverUrl: null })} />);
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByLabelText('Downloaded')).toBeInTheDocument();
    expect(screen.getByText('EN')).toBeInTheDocument();
  });

  it('shows no unread badge for zero', () => {
    renderWithCore(<Cover item={item({ unread: 0, coverUrl: null })} />);
    expect(screen.queryByText('0')).toBeNull();
  });

  it('dims and labels a series already in the library when asked to', () => {
    const { container } = renderWithCore(<Cover item={item({ inLibrary: true, coverUrl: null })} dimInLibrary />);
    expect(screen.getByText('In library')).toBeInTheDocument();
    expect(container.querySelector('.cv--dim')).not.toBeNull();
  });

  it('does not dim unless asked (the library itself shows only library series)', () => {
    const { container } = renderWithCore(<Cover item={item({ inLibrary: true, coverUrl: null })} />);
    expect(screen.queryByText('In library')).toBeNull();
    expect(container.querySelector('.cv--dim')).toBeNull();
  });

  it('renders the title as text, never as markup', () => {
    const { container } = renderWithCore(<Cover item={item({ title: '<img src=x onerror=alert(1)>', coverUrl: null })} />);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('CoverGrid', () => {
  it('links every cover to its series screen and names it by title', () => {
    renderWithCore(<CoverGrid items={[item({ id: 5, title: 'Night Tide', coverUrl: null })]} />);
    expect(screen.getByRole('link', { name: /Night Tide/ })).toHaveAttribute('href', '/manga/5');
  });

  it('lays covers out in the requested number of columns', () => {
    const { container } = renderWithCore(<CoverGrid items={manyItems(7)} columns={4} />);
    const firstRow = container.querySelector('[data-row="0"]')!;
    expect(within(firstRow as HTMLElement).getAllByRole('link')).toHaveLength(4);
  });

  it('renders only a windowed subset of 2000 items', () => {
    renderWithCore(<CoverGrid items={manyItems(2000)} />);
    const rendered = screen.getAllByRole('link').length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(100);
  });

  it('renders nothing for an empty list', () => {
    const { container } = renderWithCore(<CoverGrid items={[]} />);
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });
});
