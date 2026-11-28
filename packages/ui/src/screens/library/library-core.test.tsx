import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScriptedCore, titles } from '../../testing/scripted-core';
import { renderWithCore } from '../../testing/test-utils';
import { Library } from './Library';

// The Library on the real Core: the language filter reaches the real LibraryService query.
vi.setConfig({ testTimeout: 15_000 });
beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

describe('Library language filter on the real Core', () => {
  it('keeps only series whose source language is chosen', async () => {
    const env = await createScriptedCore([
      { id: 1, key: 'en', name: 'English Source', lang: 'en', script: () => titles('Orbit Garden') },
      { id: 2, key: 'es', name: 'Spanish Source', lang: 'es', script: () => titles('Marea Nocturna') },
    ]);
    for (const [id, key, title] of [[1, '/orbit-garden', 'Orbit Garden'], [2, '/marea-nocturna', 'Marea Nocturna']] as const) {
      const m = await env.core.library.upsertFromSource(id, { key, title });
      await env.core.library.setInLibrary(m.id, true);
    }
    renderWithCore(<Library />, { core: env.core });
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Marea Nocturna/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
    const dialog = screen.getByRole('dialog', { name: 'Filter and sort' });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Spanish' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Orbit Garden/ })).toBeNull());
    expect(screen.getByRole('link', { name: /Marea Nocturna/ })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Spanish' }));
    expect(await screen.findByRole('link', { name: /Orbit Garden/ })).toBeInTheDocument();
  });
});
