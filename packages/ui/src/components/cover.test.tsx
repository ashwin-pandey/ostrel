import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeConnectivity, renderWithCore } from '../testing/test-utils';
import { Cover } from './Cover';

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
    await act(async () => undefined); // the failed cover is now waiting for the connection
    await act(async () => connectivity.set(true));
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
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
    await act(async () => connectivity.set(true)); // a reconnect refetches a broken cover
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'app://covers/b.jpg'));
  });
});
