import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BootstrapGate } from './BootstrapGate';

const props = { appVersion: '0.1.0', osVersion: 'iOS 26.5' };

describe('BootstrapGate', () => {
  it('shows a loading state, then renders the app with the core', async () => {
    render(<BootstrapGate start={async () => 'CORE'} {...props}>{(core) => <p>app with {String(core)}</p>}</BootstrapGate>);
    expect(screen.getByText(/Starting/)).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Starting Ostrel' })).toBeInTheDocument(); // the brand loader, named
    expect(await screen.findByText('app with CORE')).toBeInTheDocument();
  });

  it('shows an error screen with Retry and Copy diagnostics when the start fails; Retry tries again', async () => {
    const start = vi.fn().mockRejectedValueOnce(new Error('database is locked')).mockResolvedValueOnce('CORE');
    render(<BootstrapGate start={start} {...props}>{() => <p>app</p>}</BootstrapGate>);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('app')).toBeInTheDocument();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('Copy diagnostics puts the version, system and error on the clipboard, without addresses', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<BootstrapGate start={async () => { throw new Error('bad https://example.invalid/x'); }} {...props}>{() => <p>app</p>}</BootstrapGate>);
    await userEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = String(writeText.mock.calls[0]![0]);
    expect(text).toContain('Ostrel 0.1.0');
    expect(text).toContain('iOS 26.5');
    expect(text).not.toMatch(/https?:\/\//);
  });
});
