import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UninstallBlockedError } from '@ostrel/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourcesList } from './SourcesList';

beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

const installed = [
  sourceInfo({ id: 1, name: 'Alpha', lang: 'en', pkgRowId: 10 }),
  sourceInfo({ id: 2, name: 'Alpha Spanish', lang: 'es', pkgRowId: 10 }), // a second source of the same package
  sourceInfo({ id: 3, name: 'Bravo', lang: 'en', pkgRowId: 11 }),
];

function setup(uninstall: (id: number, opts?: { keepLibrary?: boolean }) => Promise<void> = async () => undefined, listed = installed) {
  let current = listed;
  const sources = {
    listSources: vi.fn(async () => current),
    checkUpdates: async () => [],
    list: async () => [],
    uninstall: vi.fn(async (id: number, opts?: { keepLibrary?: boolean }) => {
      await uninstall(id, opts);
      current = current.filter((s) => s.pkgRowId !== id);
    }),
  };
  const library = { removeAllFromSource: vi.fn(async () => 3) };
  const view = renderWithCore(<SourcesList />, { overrides: { sources, library, settings: { get: async () => null, set: async () => undefined, subscribe: () => () => undefined } } as never });
  return { ...view, sources, library };
}

describe('removing an installed source', () => {
  it('every installed source has a Remove button', async () => {
    setup();
    expect(await screen.findByRole('button', { name: 'Remove Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Bravo' })).toBeInTheDocument();
  });

  it('asks first, and says that the library, the chapters and the history stay', async () => {
    const { sources } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Bravo?' });
    expect(within(dialog).getByText(/series in your library stay/i)).toBeInTheDocument();
    expect(sources.uninstall).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sources.uninstall).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Remove uninstalls the package completely when no library series uses it, and it leaves the list', async () => {
    const { sources } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Bravo?' })).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sources.uninstall).toHaveBeenCalledWith(11));
    await waitFor(() => expect(screen.queryByText('Bravo')).toBeNull());
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  describe('while series from the source are in the library', () => {
    it('refuses, says how many series must go first, and offers no way around it', async () => {
      const uninstall = vi.fn(async () => {
        throw new UninstallBlockedError(3);
      });
      const { sources } = setup(uninstall);
      await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Bravo?' })).getByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('dialog', { name: 'Remove Bravo?' });
      expect(await within(dialog).findByText(/3 series in your library come from this source/i)).toBeInTheDocument();
      expect(within(dialog).getByText(/remove them from your library first/i)).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /anyway/i })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Remove' })).toBeNull(); // the source stays until the series are gone
      expect(sources.uninstall).toHaveBeenCalledTimes(1);
      expect(sources.uninstall).toHaveBeenCalledWith(11); // never with a way to keep the library (no second argument)
    });

    it('a button removes all those series from the library, then the removal can go ahead', async () => {
      let stillUsed = true;
      const uninstall = vi.fn(async () => {
        if (stillUsed) throw new UninstallBlockedError(3);
      });
      const { sources, library } = setup(uninstall);
      library.removeAllFromSource.mockImplementation(async () => {
        stillUsed = false;
        return 3;
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Bravo?' })).getByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('dialog', { name: 'Remove Bravo?' });
      await userEvent.click(await within(dialog).findByRole('button', { name: /Remove the 3 series from my library/i }));
      await waitFor(() => expect(library.removeAllFromSource).toHaveBeenCalledWith(11));
      expect(await within(dialog).findByText(/3 series were removed from your library/i)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(sources.uninstall).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByText('Bravo')).toBeNull());
    });

    it('if removing the series fails it says so and the source stays', async () => {
      const uninstall = vi.fn(async () => {
        throw new UninstallBlockedError(3);
      });
      const { library } = setup(uninstall);
      library.removeAllFromSource.mockRejectedValue(new Error('disk full'));
      await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Bravo?' })).getByRole('button', { name: 'Remove' }));
      const dialog = await screen.findByRole('dialog', { name: 'Remove Bravo?' });
      await userEvent.click(await within(dialog).findByRole('button', { name: /Remove the 3 series from my library/i }));
      await waitFor(() => expect(library.removeAllFromSource).toHaveBeenCalled());
      await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(1)); // the reason it is refused, and the failure
      expect(screen.getByText('Bravo')).toBeInTheDocument();
    });
  });

  it('a package with several sources says that all of them go, and names them', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Alpha' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Alpha?' });
    expect(within(dialog).getByText(/all 2 sources/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Alpha Spanish/)).toBeInTheDocument();
  });

  it('any other failure is shown in plain words and the sheet stays open', async () => {
    const { sources } = setup(async () => Promise.reject(new Error('disk full')));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Bravo' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Remove Bravo?' })).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sources.uninstall).toHaveBeenCalled());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Remove Bravo?' })).toBeInTheDocument();
    expect(screen.getByText('Bravo')).toBeInTheDocument();
  });
});
