import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { renderWithCore, repo, sourceInfo } from '../testing/test-utils';
import { AddRepository } from './browse/AddRepository';
import { RemoveRepository } from './browse/RemoveRepository';
import { SourceSettings } from './browse/SourceSettings';

const never = () => new Promise<never>(() => undefined);

/** A button that started a request: busy, disabled, its own label kept, and a loader that is decorative (the label already names it). */
function expectBusyButton(name: string | RegExp) {
  const button = screen.getByRole('button', { name });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute('aria-busy', 'true');
  const loader = button.querySelector('.ostrel-loader');
  expect(loader).not.toBeNull();
  expect(loader).toHaveAttribute('aria-hidden', 'true');
  expect(within(button).queryByRole('status')).toBeNull();
}

describe('loaders where the app waits (brand loader, one pattern)', () => {
  it('Remove repository: the confirm button shows the loader while core removes it', async () => {
    renderWithCore(<RemoveRepository repo={repo({ id: 3, name: 'Mine' })} onClose={() => undefined} />, { overrides: { repos: { remove: never } } as never });
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expectBusyButton('Removing…');
  });

  it('Add repository: Preview shows the loader while the repository is fetched', async () => {
    renderWithCore(<AddRepository />, { overrides: { repos: { preview: never } } as never });
    await userEvent.type(screen.getByRole('textbox'), 'https://repo.example.invalid/catalog');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expectBusyButton('Checking…');
  });

  it('Source settings: waiting for the definitions shows a named loader in a box that keeps its size', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId/settings" element={<SourceSettings />} />
      </Routes>,
      { path: '/browse/source/70/settings', overrides: { sources: { preferences: never, listSources: async () => [sourceInfo({ id: 70 })] } } as never },
    );
    const loader = await screen.findByRole('status', { name: 'Loading settings' });
    expect(loader.closest('.loading')).toHaveAttribute('aria-busy', 'true');
  });
});

void vi;
