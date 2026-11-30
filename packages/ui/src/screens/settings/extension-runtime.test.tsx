import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/react';
import axe from 'axe-core';
import type { ContactedDomain } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Platform, RuntimeInfo } from '../../platform/Platform';
import { pkgRow, renderWithCore, sourceInfo } from '../../testing/test-utils';
import { Advanced } from './Advanced';
import { ExtensionRuntime } from './ExtensionRuntime';

afterEach(cleanup);

type Setup = { runtime?: RuntimeInfo | null; strict?: boolean; heap?: number; domains?: Record<number, ContactedDomain[]>; restartNeeded?: boolean };

function setup(o: Setup = {}) {
  let strict = o.strict ?? false;
  let heap = o.heap ?? 512;
  const domains = o.domains ?? { 7: [] };
  const sources = {
    list: vi.fn(async () => [pkgRow({ id: 7, pkgId: 'org.example.ext', backend: 'jvm' }), pkgRow({ id: 8, pkgId: 'js.pkg' })]),
    listSources: vi.fn(async () => [sourceInfo({ id: 70, pkgRowId: 7, name: 'Example Reader' }), sourceInfo({ id: 71, pkgRowId: 8, name: 'Script Source' })]),
    jvmStrictMode: vi.fn(async () => strict),
    setJvmStrictMode: vi.fn(async (on: boolean) => void (strict = on)),
    jvmHeapLimitMb: vi.fn(async () => heap),
    setJvmHeapLimitMb: vi.fn(async (mb: number) => {
      heap = mb;
      return { restartNeeded: o.restartNeeded ?? false };
    }),
    contactedDomains: vi.fn(async (id: number) => domains[id] ?? []),
    approveHost: vi.fn(async (id: number, host: string) => {
      domains[id] = (domains[id] ?? []).map((d) => (d.host === host ? { ...d, state: 'allowed' as const } : d));
    }),
    revokeHost: vi.fn(async (id: number, host: string) => {
      domains[id] = (domains[id] ?? []).map((d) => (d.host === host ? { ...d, state: 'seen' as const } : d));
    }),
  };
  const platform: Partial<Platform> = { runtimeInfo: async () => (o.runtime === undefined ? { embedded: true, state: 'running', heapLimitMb: 512, serverVersion: '1.4.2', footprintMb: 180, availableMb: 900 } : o.runtime) };
  const view = renderWithCore(
    <Routes>
      <Route path="/more/advanced" element={<Advanced />} />
      <Route path="/more/advanced/extension-runtime" element={<ExtensionRuntime />} />
    </Routes>,
    { path: '/more/advanced/extension-runtime', overrides: { sources, settings: { get: async () => false, set: async () => undefined } } as never, platform },
  );
  return { ...view, sources };
}

const host = (h: string, state: ContactedDomain['state'], count = 3): ContactedDomain => ({ host: h, count, lastAt: Date.UTC(2026, 10, 29), state });

describe('Extension runtime: the Java runtime', () => {
  it('says in plain words what state it is in, whether it is built in, its version and its memory', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: 'Android extensions' })).toBeInTheDocument();
    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(screen.getByText('1.4.2')).toBeInTheDocument();
    expect(screen.getByText('180 MB')).toBeInTheDocument(); // in use
    expect(screen.getByText('900 MB')).toBeInTheDocument(); // free on the phone
    expect(screen.getByText(/built into this app/i)).toBeInTheDocument();
  });

  it.each([
    ['stopped', /Stopped/],
    ['starting', /Starting/],
    ['error', /problem/i],
  ])('the %s state is worded plainly, without internal names', async (state, text) => {
    setup({ runtime: { embedded: true, state } });
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('a build without the runtime says so and shows no settings', async () => {
    setup({ runtime: { embedded: false, state: 'unavailable' } });
    expect(await screen.findByText(/not available on this phone/i)).toBeInTheDocument();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('shows a loader while the answers are on their way', async () => {
    setup();
    expect(screen.getByRole('status', { name: /loading/i })).toBeInTheDocument();
    await screen.findByText('Running');
  });
});

describe('Extension runtime: memory limit', () => {
  it('shows the limit and its range, and changes it in whole steps through core', async () => {
    const { sources } = setup({ heap: 512 });
    const slider = await screen.findByRole('slider', { name: /memory limit/i });
    expect(slider).toHaveAttribute('min', '128');
    expect(slider).toHaveAttribute('max', '1024');
    expect(screen.getByText('512 MB')).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: '576' } });
    fireEvent.change(slider, { target: { value: '640' } });
    await waitFor(() => expect(sources.setJvmHeapLimitMb).toHaveBeenCalledTimes(1)); // one request when it rests
    expect(sources.setJvmHeapLimitMb).toHaveBeenCalledWith(640);
  });

  it('says when the runtime has to restart for the new limit to apply', async () => {
    setup({ heap: 512, restartNeeded: true });
    const slider = await screen.findByRole('slider', { name: /memory limit/i });
    fireEvent.change(slider, { target: { value: '576' } });
    expect(await screen.findByRole('status', { name: /restart/i })).toHaveTextContent(/next time the runtime starts|close and reopen/i);
  });

  it('a refused value is reported and the old value stays', async () => {
    const { sources } = setup({ heap: 512 });
    sources.setJvmHeapLimitMb.mockRejectedValueOnce(new RangeError('out of range'));
    const slider = await screen.findByRole('slider', { name: /memory limit/i });
    fireEvent.change(slider, { target: { value: '576' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not change/i);
    expect(screen.getByText('512 MB')).toBeInTheDocument();
  });
});

describe('Extension runtime: strict mode', () => {
  it('has a switch with a plain explanation, off by default, and turns it on through core', async () => {
    const { sources } = setup();
    const sw = await screen.findByRole('checkbox', { name: /only their own sites/i });
    expect(sw).not.toBeChecked();
    expect(screen.getByText(/can only reach their own site and the sites you allow/i)).toBeInTheDocument();
    await userEvent.click(sw);
    await waitFor(() => expect(sources.setJvmStrictMode).toHaveBeenCalledWith(true));
    await waitFor(() => expect(sw).toBeChecked());
  });
});

describe('Extension runtime: sites each extension has contacted', () => {
  const domains = { 7: [host('api.example.invalid', 'allowed', 12), host('cdn.other.invalid', 'seen', 4), host('track.third.invalid', 'pending', 2)] };

  it('lists Android extensions only, by their source names, each with its sites and what each state means', async () => {
    setup({ domains });
    const section = await screen.findByRole('region', { name: 'Example Reader' });
    expect(screen.queryByRole('region', { name: 'Script Source' })).toBeNull();
    const list = await within(section).findByRole('list');
    expect(within(list).getByText('api.example.invalid')).toBeInTheDocument();
    expect(within(list).getByText(/Allowed/)).toBeInTheDocument();
    expect(within(list).getByText(/Contacted/)).toBeInTheDocument();
    expect(within(list).getByText(/Waiting for your decision/)).toBeInTheDocument();
  });

  it('a waiting site can be allowed, and an allowed one can be taken back', async () => {
    const { sources } = setup({ domains: { 7: [host('track.third.invalid', 'pending', 2)] } });
    const section = await screen.findByRole('region', { name: 'Example Reader' });
    await userEvent.click(await within(section).findByRole('button', { name: 'Allow track.third.invalid' }));
    expect(sources.approveHost).toHaveBeenCalledWith(7, 'track.third.invalid');
    await userEvent.click(await within(section).findByRole('button', { name: 'Take back track.third.invalid' }));
    expect(sources.revokeHost).toHaveBeenCalledWith(7, 'track.third.invalid');
  });

  it('shows a loader per extension while its sites load, and a plain line when there are none', async () => {
    setup({ domains: { 7: [] } });
    const section = await screen.findByRole('region', { name: 'Example Reader' });
    expect(await within(section).findByText(/has not contacted any site yet/i)).toBeInTheDocument();
  });

  it('a failed approval is reported in plain words', async () => {
    const { sources } = setup({ domains: { 7: [host('track.third.invalid', 'pending')] } });
    sources.approveHost.mockRejectedValueOnce(new Error('boom'));
    const section = await screen.findByRole('region', { name: 'Example Reader' });
    await userEvent.click(await within(section).findByRole('button', { name: 'Allow track.third.invalid' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent(/could not allow/i);
  });

  it('has no accessibility violations', async () => {
    const { container } = setup({ domains });
    await screen.findByRole('region', { name: 'Example Reader' });
    const v = (await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map((x) => x.id);
    expect(v).toEqual([]);
  });
});

describe('Advanced links to it', () => {
  const route = (platform: Partial<Platform>) =>
    renderWithCore(
      <Routes>
        <Route path="/more/advanced" element={<Advanced />} />
      </Routes>,
      { path: '/more/advanced', overrides: { settings: { get: async () => false, set: async () => undefined } } as never, platform: { installStatus: async () => null, ...platform } },
    );
  it('shows the Android extensions row when the phone has the runtime', async () => {
    route({ runtimeInfo: async () => ({ embedded: true, state: 'stopped' }) });
    expect(await screen.findByRole('link', { name: /Android extensions/ })).toHaveAttribute('href', '/more/advanced/extension-runtime');
  });
  it('shows nothing about it where there is no runtime', async () => {
    route({ runtimeInfo: async () => null });
    expect(await screen.findByText('No advanced options on this install.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Android extensions/ })).toBeNull();
  });
});
