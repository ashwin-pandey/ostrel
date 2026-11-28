import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { createStubCore } from '@ostrel/core';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { noPlatform, PlatformProvider, type Platform } from '../../platform/Platform';
import { AppRoutes } from '../../shell/AppRoutes';
import { CoreProvider } from '../../shell/CoreProvider';
import { installInfo, MS_HOUR, renderWithCore } from '../../testing/test-utils';
import { Advanced } from './Advanced';
import { ExpiryBanner } from './ExpiryBanner';
import { InstallStatus } from './InstallStatus';
import { formatRemaining } from './format-remaining';

const settingsWith = (visible: boolean) => {
  let value = visible;
  return {
    get: vi.fn(async () => value),
    set: vi.fn(async (_k: string, v: boolean) => {
      value = v;
    }),
    subscribe: () => () => undefined,
  };
};

describe('formatRemaining', () => {
  it('formats days and hours, hours and minutes, minutes, and expired', () => {
    expect(formatRemaining(2 * 24 * MS_HOUR + 4 * MS_HOUR + 20 * 60_000)).toBe('2d 4h');
    expect(formatRemaining(5 * MS_HOUR + 30 * 60_000)).toBe('5h 30m');
    expect(formatRemaining(45 * 60_000)).toBe('45 min');
    expect(formatRemaining(0)).toBe('now');
    expect(formatRemaining(-5)).toBe('now');
  });
});

describe('ExpiryBanner (on for everyone)', () => {
  it('shows nothing while the install is fine, unknown or not sideloaded', async () => {
    const { container, rerender } = renderWithCore(<ExpiryBanner />, { platform: { installStatus: async () => installInfo({ level: 'ok' }) } });
    await waitFor(() => expect(container.querySelector('.expiry-banner')).toBeNull());
    rerender(
      <MemoryRouter>
        <CoreProvider core={createStubCore()}>
          <PlatformProvider platform={{ ...noPlatform, installStatus: async () => null }}>
            <ExpiryBanner />
          </PlatformProvider>
        </CoreProvider>
      </MemoryRouter>,
    );
    expect(container.querySelector('.expiry-banner')).toBeNull();
  });

  it('warns when the install is about to expire', async () => {
    renderWithCore(<ExpiryBanner />, { platform: { installStatus: async () => installInfo({ level: 'soon', remainingMs: 36 * MS_HOUR }) } });
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(/expires in 1d 12h/);
    expect(banner).toHaveTextContent(/stop opening/);
  });

  it('is an alert when it is critical', async () => {
    renderWithCore(<ExpiryBanner />, { platform: { installStatus: async () => installInfo({ level: 'critical', remainingMs: 5 * MS_HOUR + 30 * 60_000 }) } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/expires in 5h 30m/);
  });

  it('does not depend on the owner setting and never reads it', async () => {
    const settings = settingsWith(false);
    renderWithCore(<ExpiryBanner />, { overrides: { settings: settings as never }, platform: { installStatus: async () => installInfo({ level: 'soon', remainingMs: 20 * MS_HOUR }) } });
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(settings.get).not.toHaveBeenCalled();
  });

  it('appears at the top of the app shell on every tab', async () => {
    render(
      <MemoryRouter initialEntries={['/history']}>
        <CoreProvider core={createStubCore()}>
          <PlatformProvider platform={{ ...noPlatform, installStatus: async () => installInfo({ level: 'soon', remainingMs: 20 * MS_HOUR }) }}>
            <AppRoutes />
          </PlatformProvider>
        </CoreProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/expires in 20h 0m/);
  });
});

describe('InstallStatus', () => {
  const exp = Date.UTC(2026, 10, 29, 20, 10);
  const platformWith = (info = installInfo({ remainingMs: 2 * 24 * MS_HOUR + 4 * MS_HOUR }), extra: Partial<Platform> = {}) => ({ installStatus: async () => info, ...extra });

  it('shows the countdown, the dates and the refresh method', async () => {
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith() });
    expect(await screen.findByText('2d 4h')).toBeInTheDocument();
    expect(screen.getByText('until this build expires')).toBeInTheDocument();
    expect(screen.getByText('Installed')).toBeInTheDocument();
    expect(screen.getByText('Expires')).toBeInTheDocument();
    expect(screen.getByText(new Date(exp).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))).toBeInTheDocument();
    expect(screen.getByText('Refresh method')).toBeInTheDocument();
  });

  it('warns to refresh when the install is soon or critical, and not when it is fine', async () => {
    const { unmount } = renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith(installInfo({ level: 'soon', remainingMs: 30 * MS_HOUR })) });
    expect(await screen.findByText(/Refresh the install before the countdown ends/)).toBeInTheDocument();
    unmount();
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith(installInfo({ level: 'ok' })) });
    await screen.findByText('Expires');
    expect(screen.queryByText(/Refresh the install before the countdown ends/)).toBeNull();
  });

  it('says plainly when the expiry is only an estimate or unknown', async () => {
    const { unmount } = renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith(installInfo({ method: 'stored' })) });
    expect(await screen.findByText(/estimated from the install date/i)).toBeInTheDocument();
    unmount();
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith(installInfo({ level: 'unknown', method: 'unknown', remainingMs: null, expiresAt: null, installedAt: null })) });
    expect(await screen.findByText('Expiry unknown')).toBeInTheDocument();
  });

  it('never shows an Apple Account, team id or bundle id, even if the platform hands them over', async () => {
    const leaky = { ...installInfo(), teamId: 'ABCDE12345', bundleId: 'dev.example.invalid.app', appleAccount: 'someone@example.invalid' } as never;
    const { container } = renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: { installStatus: async () => leaky } });
    await screen.findByText('Expires');
    expect(container.textContent).not.toMatch(/ABCDE12345|dev\.example|someone@|Apple Account|team id|bundle id/i);
  });

  it('states that a lost data container cannot be detected and that the reminder is always on', async () => {
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: platformWith() });
    expect(await screen.findByText(/cannot tell if its data was lost/i)).toBeInTheDocument();
    expect(screen.getByText(/Reminder 24 h before expiry/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('Back up library now exports once and hands the file to the share sheet', async () => {
    const bytes = new TextEncoder().encode('{"format":"ostrel-backup"}');
    const exportFn = vi.fn(async () => bytes);
    const shareFile = vi.fn(async () => undefined);
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never, backup: { export: exportFn } }, platform: platformWith(undefined, { shareFile }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Back up library now' }));
    await waitFor(() => expect(shareFile).toHaveBeenCalledOnce());
    expect(exportFn).toHaveBeenCalledOnce();
    const file = (shareFile.mock.calls[0] as unknown as [{ name: string; mime: string; bytes: Uint8Array }])[0];
    expect(file.name).toMatch(/^ostrel-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(file.mime).toBe('application/json');
    expect(file.bytes).toBe(bytes);
    expect(await screen.findByRole('status')).toHaveTextContent(/backup/i);
  });

  it('a failing backup shows a readable error', async () => {
    renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never, backup: { export: async () => Promise.reject(new Error('disk https://leak.example.invalid')) } }, platform: platformWith() });
    await userEvent.click(await screen.findByRole('button', { name: 'Back up library now' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('leak.example.invalid');
  });
});

describe('Advanced', () => {
  const routes = (settings: unknown, platform: Partial<Platform>, path = '/more/advanced') =>
    renderWithCore(
      <Routes>
        <Route path="/more/advanced" element={<Advanced />} />
        <Route path="/more/advanced/install-status" element={<InstallStatus />} />
      </Routes>,
      { path, overrides: { settings: settings as never }, platform },
    );

  it('on a build without an install profile there is no owner toggle and no install status', async () => {
    routes(settingsWith(true), { installStatus: async () => null });
    expect(await screen.findByText('No advanced options on this install.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('link', { name: /Install status/ })).toBeNull();
  });

  it('with a profile and the owner toggle off, the toggle is off and Install status is not offered', async () => {
    routes(settingsWith(false), { installStatus: async () => installInfo() });
    const toggle = await screen.findByRole('checkbox', { name: 'Owner options' });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('link', { name: /Install status/ })).toBeNull();
  });

  it('turning the owner toggle on saves the setting and offers Install status', async () => {
    const settings = settingsWith(false);
    routes(settings, { installStatus: async () => installInfo() });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Owner options' }));
    expect(settings.set).toHaveBeenCalledWith('installStatusVisible', true);
    expect(await screen.findByRole('link', { name: /Install status/ })).toHaveAttribute('href', '/more/advanced/install-status');
  });

  it('the Install status screen redirects back when the toggle is off', async () => {
    routes(settingsWith(false), { installStatus: async () => installInfo() }, '/more/advanced/install-status');
    expect(await screen.findByRole('checkbox', { name: 'Owner options' })).toBeInTheDocument();
    expect(screen.queryByText('until this build expires')).toBeNull();
  });

  it('the Install status screen redirects back when there is no install profile', async () => {
    routes(settingsWith(true), { installStatus: async () => null }, '/more/advanced/install-status');
    expect(await screen.findByText('No advanced options on this install.')).toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('InstallStatus and Advanced have no violations', async () => {
    const a = renderWithCore(<InstallStatus />, { overrides: { settings: settingsWith(true) as never }, platform: { installStatus: async () => installInfo({ level: 'soon' }) } });
    await screen.findByText('Expires');
    expect((await axe.run(a.container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
    a.unmount();
    const b = renderWithCore(<Advanced />, { overrides: { settings: settingsWith(true) as never }, platform: { installStatus: async () => installInfo() } });
    await screen.findByRole('checkbox', { name: 'Owner options' });
    expect((await axe.run(b.container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
  });
});
