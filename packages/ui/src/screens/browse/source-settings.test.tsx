import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SettingDef } from '@ostrel/shared';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { pkgRow, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { SourceCatalogue } from './SourceCatalogue';
import { SourceSettings } from './SourceSettings';

const defs: SettingDef[] = [
  { type: 'header', label: 'Content' },
  { type: 'toggle', key: 'nsfw', label: 'Show adult content', summary: 'Needs an account on the site', default: false },
  { type: 'select', key: 'quality', label: 'Image quality', options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }], default: 'high' },
  { type: 'multi', key: 'langs', label: 'Languages', options: [{ value: 'en', label: 'English' }, { value: 'es', label: 'Spanish' }, { value: 'fr', label: 'French' }] },
  { type: 'header', label: 'Account' },
  { type: 'text', key: 'user', label: 'Username', default: '' },
  { type: 'text', key: 'token', label: 'API token', secret: true },
];

function render(prefs: { defs: SettingDef[]; values: Record<string, string | boolean | string[]> }, extra: Record<string, unknown> = {}) {
  const setPreference = vi.fn(async () => undefined);
  const preferences = vi.fn(async () => prefs);
  const result = renderWithCore(
    <Routes>
      <Route path="/browse/source/:sourceId/settings" element={<SourceSettings />} />
    </Routes>,
    { path: '/browse/source/70/settings', overrides: { sources: { preferences, setPreference, listSources: async () => [sourceInfo({ id: 70, name: 'Example Source' })], ...extra } } as never },
  );
  return { ...result, setPreference, preferences };
}

describe('source settings (J8.3)', () => {
  it('shows every kind of setting with its current value, falling back to the default', async () => {
    render({ defs, values: { quality: 'low', langs: ['es'], user: 'sam' } });
    expect(await screen.findByText('Content')).toBeInTheDocument();
    expect(screen.getByText('Account')).toBeInTheDocument();
    const nsfw = screen.getByRole('checkbox', { name: 'Show adult content' });
    expect(nsfw).not.toBeChecked();
    expect(screen.getByText('Needs an account on the site')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Image quality' })).toHaveValue('low');
    expect(screen.getByRole('checkbox', { name: 'English' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Spanish' })).toBeChecked();
    expect(screen.getByLabelText('Username')).toHaveValue('sam');
  });

  it('a toggle saves at once with the new value', async () => {
    const { setPreference } = render({ defs, values: {} });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Show adult content' }));
    expect(setPreference).toHaveBeenCalledWith(70, 'nsfw', true);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Show adult content' })).toBeChecked());
  });

  it('a select saves the chosen option value', async () => {
    const { setPreference } = render({ defs, values: {} });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Image quality' }), 'low');
    expect(setPreference).toHaveBeenCalledWith(70, 'quality', 'low');
  });

  it('a multi-choice saves all ticked options, in the order the source lists them', async () => {
    const { setPreference } = render({ defs, values: { langs: ['fr'] } });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'English' }));
    expect(setPreference).toHaveBeenLastCalledWith(70, 'langs', ['en', 'fr']);
    await userEvent.click(screen.getByRole('checkbox', { name: 'French' }));
    expect(setPreference).toHaveBeenLastCalledWith(70, 'langs', ['en']);
  });

  it('text is saved when you leave the field or press Enter, not on every keystroke, and only if it changed', async () => {
    const { setPreference } = render({ defs, values: { user: 'sam' } });
    const field = await screen.findByLabelText('Username');
    await userEvent.type(field, 'my');
    expect(setPreference).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(setPreference).toHaveBeenCalledWith(70, 'user', 'sammy');
    setPreference.mockClear();
    await userEvent.click(field);
    await userEvent.tab(); // unchanged
    expect(setPreference).not.toHaveBeenCalled();
    await userEvent.type(field, '2{Enter}');
    expect(setPreference).toHaveBeenCalledWith(70, 'user', 'sammy2');
  });

  it('a secret is masked and is never shown as text', async () => {
    render({ defs, values: { token: 's3cret-value' } });
    const field = await screen.findByLabelText('API token');
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.queryByText('s3cret-value')).toBeNull();
    expect(field).toHaveAttribute('autocomplete', 'off');
  });

  it('a failed save puts the old value back and says which setting failed', async () => {
    const boom = Object.assign(new Error('internal detail https://leak.example.invalid'), { name: 'SettingRefusedError' });
    const { setPreference } = render({ defs, values: {} });
    setPreference.mockRejectedValueOnce(boom);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Show adult content' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Show adult content');
    expect(alert.textContent).not.toContain('leak.example.invalid');
    expect(screen.getByRole('checkbox', { name: 'Show adult content' })).not.toBeChecked();
  });

  it('a source with no settings says so', async () => {
    render({ defs: [], values: {} });
    expect(await screen.findByRole('heading', { name: /no settings/i })).toBeInTheDocument();
  });

  it('a failed load shows Retry, which asks again', async () => {
    const preferences = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ defs, values: {} });
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId/settings" element={<SourceSettings />} />
      </Routes>,
      { path: '/browse/source/70/settings', overrides: { sources: { preferences, setPreference: vi.fn(), listSources: async () => [sourceInfo({ id: 70 })] } } as never },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Content')).toBeInTheDocument();
    expect(preferences).toHaveBeenCalledTimes(2);
  });

  it('is titled with the source name and goes back to its catalogue', async () => {
    render({ defs, values: {} });
    expect(await screen.findByRole('heading', { name: /Example Source/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Example Source|Back/ })).toHaveAttribute('href', '/browse/source/70?tab=popular');
  });
});

describe('the way in from the catalogue', () => {
  it('a Settings button on a source catalogue opens its settings', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
        <Route path="/browse/source/:sourceId/settings" element={<p>settings screen</p>} />
      </Routes>,
      {
        path: '/browse/source/70?tab=popular',
        overrides: {
          sources: { listSources: async () => [sourceInfo({ id: 70 })], list: async () => [pkgRow()] },
          browse: { popular: async () => ({ items: [], hasNext: false }) },
        } as never,
      },
    );
    const link = await screen.findByRole('link', { name: 'Source settings' });
    expect(link).toHaveAttribute('href', '/browse/source/70/settings');
    await userEvent.click(link);
    expect(await screen.findByText('settings screen')).toBeInTheDocument();
    void within;
  });
});
