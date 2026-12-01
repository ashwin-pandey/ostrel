import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { category, renderWithCore } from '../../testing/test-utils';
import { Categories } from './Categories';

const three = [category({ id: 1, name: 'Reading', sort: 0 }), category({ id: 2, name: 'Plan to read', sort: 1 }), category({ id: 3, name: 'Private', sort: 2, hidden: true })];

function setup(extra: Record<string, unknown> = {}) {
  const fns = {
    list: vi.fn(async () => three),
    create: vi.fn(async (name: string) => category({ id: 9, name })),
    rename: vi.fn(async () => undefined),
    reorder: vi.fn(async () => undefined),
    setHidden: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...extra,
  };
  const view = renderWithCore(<Categories />, { overrides: { categories: fns } as never });
  return { fns, ...view };
}

describe('Categories', () => {
  it('lists the categories in order, hidden ones included', async () => {
    setup();
    const list = await screen.findByRole('list', { name: 'Categories' });
    expect(within(list).getAllByRole('listitem').map((li) => within(li).getByRole('heading', { level: 2 }).textContent)).toEqual(['Reading', 'Plan to read', 'Private']);
  });

  it('shows an empty state when there are no categories', async () => {
    setup({ list: async () => [] });
    expect(await screen.findByText('No categories yet')).toBeInTheDocument();
  });

  it('the eye button hides or shows a category in the Library', async () => {
    const { fns } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Hide Reading' }));
    expect(fns.setHidden).toHaveBeenCalledWith(1, true);
    await userEvent.click(screen.getByRole('button', { name: 'Show Private' }));
    expect(fns.setHidden).toHaveBeenCalledWith(3, false);
  });

  it('each row gives the name the room: only the eye and one actions button sit next to it', async () => {
    setup();
    const list = await screen.findByRole('list', { name: 'Categories' });
    for (const li of within(list).getAllByRole('listitem')) expect(within(li).getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
  });

  it('the actions button opens a menu for that category with its name as the title', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Plan to read' }));
    const dialog = screen.getByRole('dialog', { name: 'Plan to read' });
    for (const label of ['Rename', 'Move up', 'Move down', 'Delete']) expect(within(dialog).getByRole('button', { name: label })).toBeInTheDocument();
  });

  it('move reorders by id; the first cannot move up and the last cannot move down', async () => {
    const { fns } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Reading' }));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move up' })).toBeDisabled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move down' }));
    expect(fns.reorder).toHaveBeenCalledWith([2, 1, 3]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Private' }));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move down' })).toBeDisabled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move up' }));
    expect(fns.reorder).toHaveBeenLastCalledWith([1, 3, 2]);
  });

  it('rename opens a sheet with the current name and saves the new one', async () => {
    const { fns } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Reading' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rename' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename category' });
    const input = within(dialog).getByLabelText('Name');
    expect(input).toHaveValue('Reading');
    await userEvent.clear(input);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.type(input, 'Now reading');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(fns.rename).toHaveBeenCalledWith(1, 'Now reading');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('add creates a category with the typed name', async () => {
    const { fns } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add category' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    await userEvent.type(within(dialog).getByLabelText('Name'), '  Finished ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(fns.create).toHaveBeenCalledWith('Finished');
  });

  it('a rejected name shows a readable error and keeps the sheet open', async () => {
    setup({ create: async () => Promise.reject(Object.assign(new Error('UNIQUE constraint failed: category.name'), { name: 'Error' })) });
    await userEvent.click(await screen.findByRole('button', { name: 'Add category' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Reading');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not be saved/i);
    expect(alert.textContent).not.toContain('UNIQUE');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  const openDelete = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Reading' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
  };

  it('delete asks first, says the series stay, then removes only the category', async () => {
    const { fns } = setup();
    await openDelete();
    const dialog = screen.getByRole('dialog', { name: 'Delete this category?' });
    expect(within(dialog).getByText(/series in it stay in your library/i)).toBeInTheDocument();
    expect(fns.remove).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(fns.remove).toHaveBeenCalledWith(1);
  });

  it('cancelling the delete removes nothing', async () => {
    const { fns } = setup();
    await openDelete();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(fns.remove).not.toHaveBeenCalled();
  });

  it('the empty page has its own New category button', async () => {
    const { fns } = setup({ list: async () => [] });
    await userEvent.click(await screen.findByRole('button', { name: 'New category' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Favourites');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(fns.create).toHaveBeenCalledWith('Favourites');
  });

  it('has no accessibility violations', async () => {
    const { container } = setup();
    await screen.findByText('Plan to read');
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
  });
});
