import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStubCore, type AvailablePackage, type Repo, type SourceInfo, type SourcePkg } from '@ostrel/core';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../shell/AppRoutes';
import { CoreProvider } from '../../shell/CoreProvider';
import { available, installPlan, pkgRow, preview, repo, sourceInfo } from '../../testing/test-utils';

/** A small in-memory Core: enough behavior to walk the whole source-management flow like a user. */
function fakeCore() {
  const repos: Repo[] = [];
  const pkgs: SourcePkg[] = [];
  const entries: SourceInfo[] = [];
  const catalogue: AvailablePackage[] = [available(), available({ pkgId: 'com.example.mix', name: 'Sample Mix', contentWarning: 'mixed', sources: [{ key: 'en', name: 'Sample Mix', lang: 'en' }] })];
  const add = vi.fn(async (_url: string, ack: { understood: true }) => {
    expect(ack).toEqual({ understood: true });
    const r = repo({ id: repos.length + 1 });
    repos.push(r);
    return r;
  });
  const install = vi.fn(async () => {
    const row = pkgRow({ id: 7 });
    pkgs.push(row);
    entries.push(sourceInfo());
    catalogue[0] = available({ state: 'installed', installedVersion: 3 });
    return row;
  });
  const core = createStubCore({
    library: { list: async () => [] },
    categories: { list: async () => [] },
    repos: { list: async () => [...repos], preview: async () => preview(), add },
    sources: {
      available: async () => [...catalogue],
      list: async () => [...pkgs],
      listSources: async () => [...entries],
      checkUpdates: async () => [],
      planInstall: async () => installPlan(),
      install,
    },
    settings: { get: (async () => false) as never, set: async () => undefined, subscribe: () => () => undefined },
  });
  return { core, add, install };
}

describe('source management flow (first run to an installed source)', () => {
  it('add a repository through consent, install a source, see it under Sources', async () => {
    const { core, add, install } = fakeCore();
    render(
      <MemoryRouter initialEntries={['/library']}>
        <CoreProvider core={core}>
          <AppRoutes />
        </CoreProvider>
      </MemoryRouter>,
    );
    // first run: empty Library points the user to Browse
    expect(await screen.findByText('No sources yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add a repository' }));

    // Browse > Sources is empty and points to the repositories
    expect(await screen.findByText('No sources installed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Go to repositories' }));

    // no repositories yet; add one
    expect(await screen.findByText('No repositories yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Add repository' }));

    // empty field, preview, consent
    const field = screen.getByLabelText('Index URL');
    expect(field).toHaveValue('');
    await userEvent.type(field, 'https://repo.example.invalid/catalog');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const addButton = await screen.findByRole('button', { name: 'Add repository' });
    expect(addButton).toBeDisabled();
    expect(add).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(addButton);

    // the repository's packages: nothing installed yet, nothing preselected
    expect(await screen.findByText('Sample Mix')).toBeInTheDocument();
    expect(install).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Install Example Source' }));
    const sheet = await screen.findByRole('dialog', { name: 'Install Example Source' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Install' }));
    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(install).toHaveBeenCalledOnce();

    // back under Browse > Sources the source is listed
    await userEvent.click(screen.getByRole('link', { name: 'Browse' }));
    expect(await screen.findByText('Example Source')).toBeInTheDocument();
    expect(screen.queryByText('No sources installed')).toBeNull();
  });

  it('the Browse tab has Sources and Repositories sections and the right one is current', async () => {
    const { core } = fakeCore();
    render(
      <MemoryRouter initialEntries={['/browse/repositories']}>
        <CoreProvider core={core}>
          <AppRoutes />
        </CoreProvider>
      </MemoryRouter>,
    );
    const seg = await screen.findByRole('navigation', { name: 'Browse sections' });
    expect(within(seg).getByRole('link', { name: 'Repositories' })).toHaveAttribute('aria-current', 'page');
    expect(within(seg).getByRole('link', { name: 'Sources' })).not.toHaveAttribute('aria-current');
    // the main Browse tab stays highlighted on the nested screen
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Browse' })).toHaveAttribute('aria-current', 'page');
  });

  it('no first-run text anywhere contains an address or a source name', async () => {
    const { core } = fakeCore();
    const { container } = render(
      <MemoryRouter initialEntries={['/browse/repositories/add']}>
        <CoreProvider core={core}>
          <AppRoutes />
        </CoreProvider>
      </MemoryRouter>,
    );
    expect(container.textContent).not.toMatch(/https?:\/\//i);
    expect(container.textContent).not.toMatch(/example\.invalid/i);
    expect(screen.getByLabelText('Index URL')).not.toHaveAttribute('placeholder');
  });
});
