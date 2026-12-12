import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createStubCore } from '@ostrel/core';
import { App, createShellCore } from './app';

describe('mobile app wiring', () => {
  it('opens on the empty Library with the five tabs, with no repository or source name shown', async () => {
    window.location.hash = '';
    render(<App core={createShellCore()} />);
    expect(await screen.findByText('No sources yet')).toBeInTheDocument();
    for (const tab of ['Library', 'Updates', 'History', 'Browse', 'More']) expect(screen.getAllByText(tab).length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').not.toMatch(/https?:\/\//);
  });

  it('the shell core answers the two lists that exist and stubs the rest', async () => {
    const core = createShellCore();
    expect(await core.repos.list()).toEqual([]);
    expect(await core.sources.list()).toEqual([]);
    expect(() => core.library.list({ filters: {}, sort: 'alpha', direction: 'asc' })).toThrow('core.library.list');
  });

  it('accepts any Core, so tests and later builds can pass their own', async () => {
    window.location.hash = '#/history';
    render(<App core={createStubCore({ repos: { list: async () => [] }, history: { list: async () => [] } })} />);
    expect(await screen.findByText('Chapters you read will show up here.')).toBeInTheDocument();
  });
});
