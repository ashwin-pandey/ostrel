import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbCryptoPort, FilePort } from '@ostrel/core';
import { DB_PATH } from './adapters/dbcrypto';
import { startFreshDatabase } from './start-fresh';
import { DatabaseUnreadableError } from './adapters/db-open';
import { BootstrapGate } from './BootstrapGate';
import { UnreadableDatabase } from './UnreadableDatabase';

afterEach(cleanup);

describe('UnreadableDatabase', () => {
  const setup = (over: { onStartFresh?: () => Promise<void>; onQuit?: () => void } = {}) => {
    const onStartFresh = over.onStartFresh ?? vi.fn(async () => undefined);
    const onQuit = over.onQuit ?? vi.fn();
    render(<UnreadableDatabase onStartFresh={onStartFresh} onQuit={onQuit} />);
    return { onStartFresh, onQuit };
  };

  it('says in plain words that the key is not on this phone, and offers Start fresh and Quit', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Your library is protected with a key that is not on this phone' })).toBeInTheDocument();
    expect(screen.getByText(/has not been changed or deleted/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start fresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quit' })).toBeInTheDocument();
  });

  it('Start fresh first asks, says what will be deleted, and deletes nothing until confirmed', async () => {
    const { onStartFresh } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    expect(screen.getByRole('heading', { name: 'Start with an empty library?' })).toBeInTheDocument();
    expect(screen.getByText(/permanently deletes/i)).toBeInTheDocument();
    expect(screen.getByText(/reading progress/i)).toBeInTheDocument();
    expect(onStartFresh).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onStartFresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start fresh' })).toBeInTheDocument();
  });

  it('confirming calls start-fresh once, shows the loader meanwhile and cannot be pressed twice', async () => {
    let done!: () => void;
    const onStartFresh = vi.fn(() => new Promise<void>((r) => (done = r)));
    setup({ onStartFresh });
    await userEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete and start fresh' }));
    expect(onStartFresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: 'Starting fresh' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete and start fresh' })).toBeNull();
    done();
  });

  it('a failure is shown in plain words and the person can try again or quit', async () => {
    const onStartFresh = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);
    setup({ onStartFresh });
    await userEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete and start fresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not start fresh/i);
    expect(screen.getByRole('button', { name: 'Quit' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete and start fresh' }));
    await waitFor(() => expect(onStartFresh).toHaveBeenCalledTimes(2));
  });

  it('Quit calls quit and never touches the library', async () => {
    const { onQuit, onStartFresh } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }));
    expect(onQuit).toHaveBeenCalledTimes(1);
    expect(onStartFresh).not.toHaveBeenCalled();
  });
});

describe('BootstrapGate with an unreadable library', () => {
  const props = { appVersion: '0.1.0', osVersion: 'iOS 26.5' };

  it('shows this screen instead of the generic start-up error, and starts again after Start fresh', async () => {
    const start = vi.fn().mockRejectedValueOnce(new DatabaseUnreadableError()).mockResolvedValueOnce('CORE');
    const startFresh = vi.fn(async () => undefined);
    render(<BootstrapGate start={start} startFresh={startFresh} quit={vi.fn()} {...props}>{(c) => <p>app {String(c)}</p>}</BootstrapGate>);
    expect(await screen.findByRole('heading', { name: 'Your library is protected with a key that is not on this phone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete and start fresh' }));
    expect(await screen.findByText('app CORE')).toBeInTheDocument();
    expect(startFresh).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('any other start-up error keeps the generic screen with Retry', async () => {
    render(<BootstrapGate start={async () => { throw new Error('database is locked'); }} startFresh={vi.fn()} quit={vi.fn()} {...props}>{() => <p>app</p>}</BootstrapGate>);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull();
  });
});

describe('startFreshDatabase', () => {
  it('asks core to remove the database at its device path and replace the key, through the given ports', async () => {
    const removed: string[] = [];
    const calls: string[] = [];
    const files = { remove: async (p: string) => void removed.push(p) } as unknown as FilePort;
    const crypto = { deleteKey: async () => void calls.push('deleteKey'), createKey: async () => void calls.push('createKey') } as unknown as DbCryptoPort;
    await startFreshDatabase({ files, crypto });
    expect(removed).toContain(DB_PATH);
    expect(removed.every((p) => p.startsWith(DB_PATH) || p.startsWith('db/'))).toBe(true);
    expect(calls).toEqual(['deleteKey', 'createKey']);
  });
});
