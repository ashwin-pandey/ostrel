import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeConnectivity, renderWithCore } from '../testing/test-utils';
import { Cover, CoverTile } from './Cover';

const item = { id: 1, sourceId: 7, title: 'Zeta', coverUrl: 'https://img.example.invalid/c.jpg' };
const loaded = { path: 'covers/a.jpg', mime: 'image/jpeg' };

function setup(load: ReturnType<typeof vi.fn>, online = true) {
  const connectivity = fakeConnectivity(online);
  const view = renderWithCore(<Cover item={item} />, {
    overrides: { images: { load } } as never,
    platform: { connectivity, fileUrl: (p: string) => `app://${p}` },
  });
  return { ...view, connectivity };
}

describe('Cover recovers from a failed load', () => {
  it('a cover that failed while offline loads when the connection returns', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(loaded);
    const { container, connectivity } = setup(load, false);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Z')).toBeInTheDocument(); // the letter tile
    await waitFor(() => expect(connectivity.listeners()).toBe(1)); // the failed cover is now waiting for the connection
    await act(async () => connectivity.set(true));
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull(), { timeout: 3000 });
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.querySelector('img')).toHaveAttribute('src', 'app://covers/a.jpg');
  });

  it('an image error does not stick: when the image data arrives again the image is shown', async () => {
    const load = vi.fn().mockResolvedValue(loaded);
    const { container, connectivity } = setup(load);
    const img = await waitFor(() => {
      const el = container.querySelector('img');
      expect(el).not.toBeNull();
      return el as HTMLImageElement;
    });
    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull(); // the tile while the image is broken
    load.mockResolvedValue({ path: 'covers/b.jpg', mime: 'image/jpeg' });
    await waitFor(() => expect(connectivity.listeners()).toBe(1)); // the broken cover is waiting for the connection
    await act(async () => connectivity.set(true)); // a reconnect refetches a broken cover
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'app://covers/b.jpg'));
  });
});

describe('CoverTile: the poster on screens that are not the library grid', () => {
  const tile = (load: ReturnType<typeof vi.fn>, coverUrl: string | null = 'https://img.example.invalid/c.jpg') =>
    renderWithCore(<CoverTile id={3} sourceId={7} title="Zeta" coverUrl={coverUrl} className="cv--sm" />, {
      overrides: { images: { load } } as never,
      platform: { fileUrl: (p: string) => `app://${p}` },
    });

  it('shows the real poster once it has loaded, with the size class it was given', async () => {
    const load = vi.fn().mockResolvedValue(loaded);
    const { container } = tile(load);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'app://covers/a.jpg'));
    expect(container.querySelector('.cv')).toHaveClass('cv--sm');
    expect(load).toHaveBeenCalledWith({ sourceId: 7, url: 'https://img.example.invalid/c.jpg' }, expect.anything());
  });

  it('shows the letter while it loads, and when there is no cover at all', async () => {
    const load = vi.fn();
    const { container } = tile(load, null);
    expect(screen.getByText('Z')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});
