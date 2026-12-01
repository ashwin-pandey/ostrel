import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SettingKey } from '@ostrel/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourcesList } from './SourcesList';

beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

const sources = [
  sourceInfo({ id: 1, name: 'Alpha', lang: 'en' }),
  sourceInfo({ id: 2, name: 'Bravo', lang: 'en' }),
  sourceInfo({ id: 3, name: 'Charlie', lang: 'es' }),
  sourceInfo({ id: 4, name: 'Delta', lang: 'ja' }),
];

function setup(stored: string[] | null = null, list = sources) {
  let value = stored;
  const set = vi.fn(async (key: SettingKey, v: unknown) => {
    if (key === 'sourceLanguages') value = v as string[] | null;
  });
  const settings = { get: async (key: SettingKey) => (key === 'sourceLanguages' ? value : undefined), set, subscribe: () => () => undefined };
  const view = renderWithCore(<SourcesList />, { overrides: { settings, sources: { listSources: async () => list, checkUpdates: async () => [], list: async () => [] } } as never });
  return { ...view, set };
}
const names = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('the Sources tab can show only the languages you pick', () => {
  it('shows every language until a choice is made, and says so on the filter button', async () => {
    setup();
    await screen.findByText('Alpha');
    expect(names()).toEqual(['English', 'Japanese', 'Spanish']);
    expect(screen.getByRole('button', { name: /Languages: All/ })).toBeInTheDocument();
  });

  it('the sheet lists each language with how many sources it has, all ticked at first', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: /Languages/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Languages' });
    for (const [label, count] of [['English', 2], ['Spanish', 1], ['Japanese', 1]] as const) {
      const box = within(dialog).getByRole('checkbox', { name: new RegExp(`${label}.*${count}`) });
      expect(box).toBeChecked();
    }
  });

  it('unticking a language hides its sources and remembers the choice', async () => {
    const { set } = setup();
    await userEvent.click(await screen.findByRole('button', { name: /Languages/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Languages' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Japanese/ }));
    await waitFor(() => expect(set).toHaveBeenCalledWith('sourceLanguages', ['en', 'es']));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('Delta')).toBeNull());
    expect(names()).toEqual(['English', 'Spanish']);
    expect(screen.getByRole('button', { name: /Languages: English, Spanish/ })).toBeInTheDocument();
  });

  it('ticking every language again goes back to showing all, stored as null', async () => {
    const { set } = setup(['en']);
    await userEvent.click(await screen.findByRole('button', { name: /Languages/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Languages' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Spanish/ }));
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Japanese/ }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith('sourceLanguages', null));
  });

  it('Select all and Unselect all tick or untick every language at once', async () => {
    const { set } = setup();
    await userEvent.click(await screen.findByRole('button', { name: /Languages/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Languages' });
    const boxes = () => within(dialog).getAllByRole('checkbox');
    expect(within(dialog).getByRole('button', { name: 'Select all' })).toBeDisabled(); // everything is ticked already
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unselect all' }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith('sourceLanguages', []));
    await waitFor(() => expect(boxes().every((b) => !(b as HTMLInputElement).checked)).toBe(true));
    expect(within(dialog).getByRole('button', { name: 'Unselect all' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Select all' }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith('sourceLanguages', null));
    await waitFor(() => expect(boxes().every((b) => (b as HTMLInputElement).checked)).toBe(true));
  });

  it('with nothing selected the list says so and offers to show all languages', async () => {
    setup([]);
    expect(await screen.findByText(/No sources in the languages you picked/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Languages: None/ })).toBeInTheDocument();
  });

  it('a saved choice is applied the moment the tab opens', async () => {
    setup(['es']);
    await screen.findByText('Charlie');
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(names()).toEqual(['Spanish']);
  });

  it('a choice that matches none of the installed sources says so and offers to show all', async () => {
    const { set } = setup(['de']);
    expect(await screen.findByText(/No sources in the languages you picked/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all languages' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith('sourceLanguages', null));
  });

  it('with sources in only one language there is nothing to filter, so no filter button', async () => {
    setup(null, [sources[0]!, sources[1]!]);
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', { name: /Languages/ })).toBeNull();
  });
});
