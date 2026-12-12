import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithCore } from '../../testing/test-utils';
import type { BuildInfo } from '../../platform/Platform';
import { About } from './About';
import { More } from './More';

const buildInfo: BuildInfo = { version: '0.4.1', build: '337', commit: 'abcdef0123456789', dirty: true, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'debug' };
const platform = {
  appVersion: '0.4.1',
  buildInfo,
  deviceInfo: async () => ({ osVersion: 'iOS 26.5', model: 'iPhone16,1' }),
  runtimeInfo: async () => ({ embedded: true, state: 'running', heapLimitMb: 512, serverVersion: '1.2.3-abc1234' }),
};

describe('About shows the build', () => {
  it('lists version, build, commit with a dirty marker, build time and build type', async () => {
    renderWithCore(<About />, { platform });
    const rows = await screen.findByRole('list', { name: 'Build information' });
    const text = (label: string) => rows.querySelector(`[data-row="${label}"]`)?.textContent ?? '';
    expect(text('Version')).toContain('0.4.1');
    expect(text('Build')).toContain('337');
    expect(text('Commit')).toContain('abcdef0 (uncommitted changes)');
    expect(text('Built')).toContain('2026-11-29 21:34 UTC');
    expect(text('Build type')).toContain('debug');
  });

  it('shows the iOS version and device model, and the extension runtime section', async () => {
    renderWithCore(<About />, { platform });
    expect(await screen.findByText('iPhone16,1')).toBeInTheDocument();
    expect(screen.getByText('iOS 26.5')).toBeInTheDocument();
    const runtime = screen.getByRole('list', { name: 'Android extension runtime' });
    const row = (label: string) => runtime.querySelector(`[data-row="${label}"]`)?.textContent ?? '';
    expect(row('Embedded')).toContain('Yes');
    expect(row('Heap limit')).toContain('512 MB');
    expect(row('Server version')).toContain('1.2.3-abc1234');
    expect(row('State')).toContain('running');
  });

  it('names the operating system after the device: Android shows "Android version"', async () => {
    renderWithCore(<About />, { platform: { ...platform, deviceInfo: async () => ({ osVersion: 'Android 11', model: 'M2010J19SI' }) } });
    expect(await screen.findByText('M2010J19SI')).toBeInTheDocument();
    expect(screen.getByText('Android version')).toBeInTheDocument();
    expect(screen.queryByText('iOS version')).toBeNull();
  });

  it('says no when the runtime is not embedded, and leaves out what it does not know', async () => {
    renderWithCore(<About />, { platform: { ...platform, runtimeInfo: async () => ({ embedded: false, state: 'unavailable' }) } });
    const runtime = await screen.findByRole('list', { name: 'Android extension runtime' });
    expect(runtime.querySelector('[data-row="Embedded"]')?.textContent).toContain('No');
    expect(runtime.querySelector('[data-row="Heap limit"]')).toBeNull();
    expect(runtime.querySelector('[data-row="Server version"]')).toBeNull();
  });

  it('a failing device or runtime read never breaks the screen', async () => {
    renderWithCore(<About />, { platform: { ...platform, deviceInfo: async () => { throw new Error('no'); }, runtimeInfo: async () => { throw new Error('no'); } } });
    expect(await screen.findByRole('list', { name: 'Build information' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No sources included' })).toBeInTheDocument();
  });

  it('copies a plain-text block for a bug report and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithCore(<About />, { platform });
    await screen.findByText('iPhone16,1');
    fireEvent.click(screen.getByRole('button', { name: 'Copy build info' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]![0] as string;
    expect(copied).toContain('Ostrel 0.4.1 (337)');
    expect(copied).toContain('Commit abcdef0 (uncommitted changes)');
    expect(copied).toContain('iPhone16,1, iOS 26.5');
    expect(copied).toContain('Android extension runtime: included, running, heap limit 512 MB, server 1.2.3-abc1234');
    expect(copied).not.toMatch(/https?:\/\/|\/private\/|\/Users\//);
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
  });

  it('says so when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    renderWithCore(<About />, { platform });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy build info' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/could not copy/i);
  });

  it('still shows the version line in the header', async () => {
    renderWithCore(<About />, { platform });
    expect(screen.getAllByText(/0\.4\.1/).length).toBeGreaterThan(0);
  });
});

describe('More shows the build number', () => {
  it('reads "Version 0.4.1 (337)"', () => {
    renderWithCore(<More />, { platform });
    expect(screen.getByText(/Version 0\.4\.1 \(337\)/)).toBeInTheDocument();
  });
});

describe('About: Copy diagnostics log', () => {
  const log = ['2025-11-29T21:20:00.000Z I [JvmServer] web.open call=c7 host=example.invalid ua=yes visible=false timeoutMs=120000', '2025-11-29T21:20:04.200Z I [JvmServer] web.result solved ms=4200'].join('\n');

  it('has no such button where the platform keeps no log', async () => {
    renderWithCore(<About />, { platform });
    await screen.findByRole('list', { name: 'Build information' });
    expect(screen.queryByRole('button', { name: 'Copy diagnostics log' })).toBeNull();
  });

  it('copies the newest lines, scrubbed once more, and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const dirty = `${log}\nopen https://leak.example.invalid/x at /private/var/mobile/y token ${'ab'.repeat(20)}`;
    renderWithCore(<About />, { platform: { ...platform, diagnosticsLog: async () => dirty } });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics log' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]![0] as string;
    expect(copied).toContain('web.result solved ms=4200');
    expect(copied).not.toMatch(/leak\.example|\/private|https?:|abababab/);
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
  });

  it('keeps at most the last 200 lines', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const many = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    renderWithCore(<About />, { platform: { ...platform, diagnosticsLog: async () => many } });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics log' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const lines = (writeText.mock.calls[0]![0] as string).split('\n');
    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe('line 300');
    expect(lines.at(-1)).toBe('line 499');
  });

  it('says so when there is nothing logged yet or the log cannot be read', async () => {
    renderWithCore(<About />, { platform: { ...platform, diagnosticsLog: async () => '' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics log' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing has been logged yet.');
    cleanup();
    renderWithCore(<About />, { platform: { ...platform, diagnosticsLog: async () => null } });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics log' }));
    expect(await screen.findByRole('status')).toHaveTextContent('The log could not be read.');
  });

  it('says so when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    renderWithCore(<About />, { platform: { ...platform, diagnosticsLog: async () => log } });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics log' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/could not copy/i);
  });
});
