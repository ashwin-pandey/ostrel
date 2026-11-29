import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installPlan, renderWithCore, repo, updatePlan } from '../../testing/test-utils';
import { InstallSheet } from './InstallSheet';
import { KeyChanged } from './KeyChanged';
import { UpdateApproval } from './UpdateApproval';

const noop = () => undefined;

describe('InstallSheet', () => {
  it('lists every domain and permission from the plan, the content warning and the package hash', () => {
    renderWithCore(<InstallSheet plan={installPlan()} installing={false} onInstall={noop} onCancel={noop} />);
    const dialog = screen.getByRole('dialog', { name: 'Install Example Source' });
    expect(within(dialog).getByText('example.invalid')).toBeInTheDocument();
    expect(within(dialog).getByText('*.cdn.example.invalid')).toBeInTheDocument();
    expect(within(dialog).getByText('Network')).toBeInTheDocument();
    expect(within(dialog).getByText('Storage')).toBeInTheDocument();
    expect(within(dialog).queryByText('Cookies')).toBeNull();
    expect(within(dialog).getByText('Safe')).toBeInTheDocument();
    expect(dialog.textContent?.replace(/\s/g, '')).toContain('4be190a7c3d26f18aa00bb11cc22dd33ee44ff5566778899aabbccddeeff0011');
    expect(within(dialog).getByText(/version 3/i)).toBeInTheDocument();
  });

  it('shows cookies and captcha permissions when the plan asks for them', () => {
    renderWithCore(<InstallSheet plan={installPlan({ permissions: ['net', 'cookies', 'captcha'] })} installing={false} onInstall={noop} onCancel={noop} />);
    expect(screen.getByText('Cookies')).toBeInTheDocument();
    expect(screen.getByText('Verification')).toBeInTheDocument();
  });

  it('names a package host that is not the repository host', () => {
    renderWithCore(<InstallSheet plan={installPlan({ extraHost: 'files.example.invalid' })} installing={false} onInstall={noop} onCancel={noop} />);
    expect(screen.getByText(/files\.example\.invalid/)).toBeInTheDocument();
  });

  it('shows no extra-host line when the package comes from the repository host', () => {
    renderWithCore(<InstallSheet plan={installPlan()} installing={false} onInstall={noop} onCancel={noop} />);
    expect(screen.queryByText(/downloaded from/i)).toBeNull();
  });

  it('labels mixed and NSFW content warnings and a novel package', () => {
    renderWithCore(<InstallSheet plan={installPlan({ contentWarning: 'nsfw', contentType: 'novel' })} installing={false} onInstall={noop} onCancel={noop} />);
    expect(screen.getByText('NSFW')).toBeInTheDocument();
    expect(screen.getByText('Novel')).toBeInTheDocument();
  });

  it('Install calls onInstall once; while installing the button is disabled so a second tap does nothing', async () => {
    const onInstall = vi.fn();
    const { rerender } = renderWithCore(<InstallSheet plan={installPlan()} installing={false} onInstall={onInstall} onCancel={noop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(onInstall).toHaveBeenCalledOnce();
    rerender(<InstallSheet plan={installPlan()} installing={true} onInstall={onInstall} onCancel={noop} />);
    const button = screen.getByRole('button', { name: /Installing|Install/ });
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onInstall).toHaveBeenCalledOnce();
  });

  it('Cancel and Escape close the sheet; Cancel is disabled while installing', async () => {
    const onCancel = vi.fn();
    const { rerender } = renderWithCore(<InstallSheet plan={installPlan()} installing={false} onInstall={noop} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(2);
    rerender(<InstallSheet plan={installPlan()} installing={true} onInstall={noop} onCancel={onCancel} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('shows an install error', () => {
    renderWithCore(<InstallSheet plan={installPlan()} installing={false} error="The package did not match its signature." onInstall={noop} onCancel={noop} />);
    expect(screen.getByRole('alert')).toHaveTextContent('did not match its signature');
  });

  it('renders the source name as text, never as markup', () => {
    const { container } = renderWithCore(<InstallSheet plan={installPlan({ name: '<b>Bold</b>' })} installing={false} onInstall={noop} onCancel={noop} />);
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('UpdateApproval', () => {
  it('marks added domains and added permissions as Added', () => {
    renderWithCore(<UpdateApproval plan={updatePlan()} applying={false} onApprove={noop} onCancel={noop} />);
    const dialog = screen.getByRole('dialog', { name: 'Update needs your approval' });
    expect(within(dialog).getByText(/version 3 to 4/i)).toBeInTheDocument();
    const domain = within(dialog).getByText('img.example.invalid').closest('li')!;
    expect(within(domain).getByText('Added')).toBeInTheDocument();
    const cookies = within(dialog).getByText('Cookies').closest('li')!;
    expect(within(cookies).getByText('Added')).toBeInTheDocument();
    // Approve stays off until the user ticks that they have read what was added (see source-trust.test.tsx).
    expect(within(dialog).getByRole('button', { name: 'Approve and update' })).toBeDisabled();
    expect(within(dialog).getByRole('checkbox', { name: /approve what was added/i })).not.toBeChecked();
  });

  it('shows a changed content warning', () => {
    renderWithCore(<UpdateApproval plan={updatePlan({ addedDomains: [], addedPermissions: [], contentWarning: { from: 'safe', to: 'mixed' } })} applying={false} onApprove={noop} onCancel={noop} />);
    expect(screen.getByText(/Safe to Mixed/)).toBeInTheDocument();
  });

  it('a plan that needs no approval is a plain Update confirmation', () => {
    renderWithCore(<UpdateApproval plan={updatePlan({ requiresReapproval: false, addedDomains: [], addedPermissions: [] })} applying={false} onApprove={noop} onCancel={noop} />);
    expect(screen.getByRole('dialog', { name: 'Update Example Source' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
  });

  it('a changed repository key blocks the update and offers no approve button', () => {
    renderWithCore(<UpdateApproval plan={updatePlan({ keyChanged: true })} applying={false} onApprove={noop} onCancel={noop} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/signing key changed/i);
    expect(screen.queryByRole('button', { name: /Approve|Update$/ })).toBeNull();
  });

  it('Approve calls onApprove once and is disabled while applying; Not now closes', async () => {
    const onApprove = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = renderWithCore(<UpdateApproval plan={updatePlan()} applying={false} onApprove={onApprove} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onCancel).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('checkbox', { name: /approve what was added/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Approve and update' }));
    expect(onApprove).toHaveBeenCalledOnce();
    rerender(<UpdateApproval plan={updatePlan()} applying={true} onApprove={onApprove} onCancel={onCancel} />);
    expect(screen.getByRole('button', { name: /Updating|Approve and update/ })).toBeDisabled();
  });
});

describe('KeyChanged', () => {
  it('explains the changed key, shows the pinned key and the date, and shows no source list', () => {
    const { container } = renderWithCore(<KeyChanged repo={repo({ keyChanged: true, name: 'Community Mirror' })} removing={false} onRemove={noop} onKeep={noop} />);
    expect(screen.getByRole('heading', { name: 'Community Mirror' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/signing key changed/i);
    expect(screen.getByText(/Pinned key/)).toBeInTheDocument();
    expect(screen.getByText(/Pinned on/)).toBeInTheDocument();
    expect(container.querySelector('[data-testid="source-list"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });

  it('Remove asks for confirmation, then calls onRemove once', async () => {
    const onRemove = vi.fn();
    renderWithCore(<KeyChanged repo={repo({ keyChanged: true })} removing={false} onRemove={onRemove} onKeep={noop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove repository' }));
    expect(onRemove).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('cancelling the confirmation removes nothing', async () => {
    const onRemove = vi.fn();
    renderWithCore(<KeyChanged repo={repo({ keyChanged: true })} removing={false} onRemove={onRemove} onKeep={noop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove repository' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('Keep hidden calls onKeep', async () => {
    const onKeep = vi.fn();
    renderWithCore(<KeyChanged repo={repo({ keyChanged: true })} removing={false} onRemove={noop} onKeep={onKeep} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep hidden' }));
    expect(onKeep).toHaveBeenCalledOnce();
  });
});
