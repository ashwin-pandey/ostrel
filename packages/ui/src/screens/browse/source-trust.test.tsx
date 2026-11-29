import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReapprovalRequiredError, RepoKeyChangedError, type UpdatePlan } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pkgRow, renderWithCore, sourceInfo, updatePlan } from '../../testing/test-utils';
import { describeError } from './errors';
import { SourceCatalogue } from './SourceCatalogue';
import { SourcesList } from './SourcesList';

beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

const widening = (over: Partial<UpdatePlan> = {}) =>
  updatePlan({ pkgRowId: 7, name: 'Example Source', fromVersion: 1, toVersion: 2, addedDomains: ['cdn.example.invalid'], addedPermissions: ['cookies'], requiresReapproval: true, keyChanged: false, ...over });

function list(plan: UpdatePlan, applyUpdate = vi.fn(async () => pkgRow())) {
  renderWithCore(<SourcesList />, {
    overrides: {
      sources: {
        listSources: async () => [sourceInfo({ id: 70, name: 'Example Source', pkgRowId: 7 })],
        checkUpdates: async () => [{ pkgRowId: 7, pkgId: 'com.example.one', name: 'Example Source', from: plan.fromVersion, to: plan.toVersion, requiresReapproval: plan.requiresReapproval }],
        planUpdate: async () => plan,
        applyUpdate,
        list: async () => [pkgRow()],
      },
    } as never,
  });
  return applyUpdate;
}
const open = async () => userEvent.click(await screen.findByRole('button', { name: 'Review update of Example Source' }));

describe('approving an update that widens what a source may do', () => {
  it('shows what was added and keeps Approve disabled until the user ticks that they have read it', async () => {
    list(widening());
    await open();
    const dialog = await screen.findByRole('dialog', { name: /needs your approval/i });
    expect(within(dialog).getByText('cdn.example.invalid')).toBeInTheDocument();
    const approve = within(dialog).getByRole('button', { name: /Approve and update/ });
    expect(approve).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /approve what was added/i }));
    expect(approve).toBeEnabled();
  });

  it('passes approveWidening true only after that acknowledgement', async () => {
    const apply = list(widening());
    await open();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /approve what was added/i }));
    await userEvent.click(within(dialog).getByRole('button', { name: /Approve and update/ }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    const [plan, confirm, opts] = apply.mock.calls[0] as unknown as [UpdatePlan, true, { approveWidening: boolean }];
    expect(plan.pkgRowId).toBe(7);
    expect(confirm).toBe(true);
    expect(opts).toEqual({ approveWidening: true });
  });

  it('an update that adds nothing needs no acknowledgement and passes approveWidening false', async () => {
    const apply = list(widening({ addedDomains: [], addedPermissions: [], requiresReapproval: false }));
    await open();
    const dialog = await screen.findByRole('dialog', { name: /Update Example Source/ });
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect((apply.mock.calls[0] as unknown[])[2]).toEqual({ approveWidening: false });
  });

  it('the acknowledgement is forgotten when the sheet is closed and opened again', async () => {
    list(widening());
    await open();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('checkbox', { name: /approve what was added/i }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Not now' }));
    await open();
    expect(within(await screen.findByRole('dialog')).getByRole('checkbox', { name: /approve what was added/i })).not.toBeChecked();
  });

  it('a changed key cannot be approved at all', async () => {
    const apply = list(widening({ keyChanged: true }));
    await open();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: /update/i })).toBeNull();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it('a refusal from core (the update widened since the plan) reads as its own message and keeps the sheet open', async () => {
    const apply = vi.fn(async () => {
      throw new ReapprovalRequiredError({ addedDomains: ['x.example.invalid'], addedPermissions: [], contentWarningChanged: false });
    });
    list(widening(), apply as never);
    await open();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /approve what was added/i }));
    await userEvent.click(within(dialog).getByRole('button', { name: /Approve and update/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/more access than before/i);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('describeError for the trust errors', () => {
  it('has its own sentences', () => {
    expect(describeError(new ReapprovalRequiredError({ addedDomains: [], addedPermissions: [], contentWarningChanged: false }))).toMatch(/more access than before/i);
    expect(describeError(new RepoKeyChangedError())).toMatch(/signing key/i);
  });
});

describe('a source whose repository changed its signing key', () => {
  const blockedList = (repoId: number | null = 1) =>
    renderWithCore(<SourcesList />, {
      overrides: {
        sources: {
          listSources: async () => [sourceInfo({ id: 70, name: 'Example Source', pkgRowId: 7, blocked: 'key-changed' }), sourceInfo({ id: 71, name: 'Other Source', pkgRowId: 8 })],
          checkUpdates: async () => [],
          list: async () => [pkgRow({ id: 7, repoId }), pkgRow({ id: 8, repoId: 2, pkgId: 'com.example.two' })],
        },
      } as never,
    });

  it('stays listed, says why, and does not open a catalogue', async () => {
    blockedList();
    const row = (await screen.findByText('Example Source')).closest('li')!;
    expect(within(row).getByText('Key changed')).toBeInTheDocument();
    expect(within(row).getByText(/signing key changed/i)).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: /Open Example Source|Latest of|Popular of/ })).toBeNull();
    // The healthy source next to it is unaffected.
    expect(screen.getByRole('link', { name: 'Open Other Source' })).toBeInTheDocument();
  });

  it('offers a Review link to its repository, where the key-changed screen explains and offers removal', async () => {
    blockedList(1);
    const row = (await screen.findByText('Example Source')).closest('li')!;
    expect(within(row).getByRole('link', { name: 'Review repository of Example Source' })).toHaveAttribute('href', '/browse/repositories/1');
  });

  it('has no Review link when the repository is gone, but still says it is blocked', async () => {
    blockedList(null);
    const row = (await screen.findByText('Example Source')).closest('li')!;
    expect(within(row).queryByRole('link')).toBeNull();
    expect(within(row).getByText('Key changed')).toBeInTheDocument();
  });

  it('opening its catalogue directly shows the key message and a way to the repository, not a plain Retry', async () => {
    renderWithCore(
      <Routes>
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
      </Routes>,
      {
        path: '/browse/source/70',
        overrides: {
          browse: {
            popular: async () => {
              throw new RepoKeyChangedError();
            },
          },
          sources: { listSources: async () => [sourceInfo({ id: 70, name: 'Example Source', pkgRowId: 7, blocked: 'key-changed' })], list: async () => [pkgRow({ id: 7, repoId: 1 })] },
        } as never,
      },
    );
    expect(await screen.findByText('The signing key of this repository changed.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Review repository/ })).toHaveAttribute('href', '/browse/repositories/1');
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });
});
