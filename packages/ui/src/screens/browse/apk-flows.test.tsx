import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { FINGERPRINT, installPlan, preview, renderWithCore, repo, sourceInfo, pkgRow } from '../../testing/test-utils';
import { AddRepository } from './AddRepository';
import { InstallSheet } from './InstallSheet';
import { SourcesList } from './SourcesList';

const APK_NOTICE = 'These are Android extensions. They run as code on this device, outside the sandbox, with network access.';
const SIGNER = '77aa11bb22cc33dd44ee55ff66007711228899aabbccddeeff00112233445566';
const APK_HASH = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const noop = () => undefined;

const apkPreview = (o = {}) => preview({ kind: 'apk', unsandboxedNoticeText: APK_NOTICE, ...o });
const apkPlan = (o = {}) =>
  installPlan({ backend: 'jvm', trustTier: 'unsandboxed', domains: [], permissions: [], signerSha256: SIGNER, apkSha256: APK_HASH, androidPermissions: ['android.permission.INTERNET', 'android.permission.WAKE_LOCK'], ...o });

function renderAdd(overrides = {}) {
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/add" element={<AddRepository />} />
      <Route path="/browse/repositories/:repoId" element={<p>repo screen</p>} />
    </Routes>,
    { path: '/browse/repositories/add', overrides },
  );
}
const field = () => screen.getByLabelText('Index URL') as HTMLInputElement;

describe('adding an Android extension repository (J8.1)', () => {
  it('offers the two repository types and defaults to the signed catalog', () => {
    renderAdd();
    const group = screen.getByRole('radiogroup', { name: 'Repository type' });
    expect(within(group).getByRole('radio', { name: 'Signed catalog' })).toBeChecked();
    expect(within(group).getByRole('radio', { name: 'Android extensions' })).not.toBeChecked();
  });

  it('a signed catalog is previewed exactly as before: the address alone, no kind', async () => {
    const previewFn = vi.fn(async () => preview());
    renderAdd({ repos: { preview: previewFn } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview repository' });
    expect(previewFn).toHaveBeenCalledWith('https://repo.example.invalid/x');
  });

  it('an Android extensions repository is previewed with its kind', async () => {
    const previewFn = vi.fn(async () => apkPreview());
    renderAdd({ repos: { preview: previewFn } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview repository' });
    expect(previewFn).toHaveBeenCalledWith('https://repo.example.invalid/x', { kind: 'apk' });
  });

  it('shows the second notice with its own tick, and Add needs both ticks', async () => {
    renderAdd({ repos: { preview: async () => apkPreview() } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(APK_NOTICE)).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add repository' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    expect(add).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand this code is not sandboxed' }));
    expect(add).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    expect(add).toBeDisabled();
  });

  it('adds with both acknowledgements and the kind, then opens the repository', async () => {
    const add = vi.fn(async () => repo({ id: 5 }));
    renderAdd({ repos: { preview: async () => apkPreview(), add } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand this code is not sandboxed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(await screen.findByText('repo screen')).toBeInTheDocument();
    expect(add).toHaveBeenCalledWith('https://repo.example.invalid/x', { understood: true, understoodUnsandboxed: true }, { kind: 'apk' });
  });

  it('refuses to add when core did not supply the second notice', async () => {
    const add = vi.fn();
    renderAdd({ repos: { preview: async () => preview({ kind: 'apk' }), add } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/second notice/i);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    expect(screen.getByRole('button', { name: 'Add repository' })).toBeDisabled();
    expect(add).not.toHaveBeenCalled();
  });

  it('a signed catalog never shows the second notice, even if core sent text', async () => {
    renderAdd({ repos: { preview: async () => preview({ unsandboxedNoticeText: APK_NOTICE }) } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview repository' });
    expect(screen.queryByText(APK_NOTICE)).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'I understand this code is not sandboxed' })).toBeNull();
  });

  it('shows the pinned fingerprint label as the index key for an Android repository, with no claim that packages are signed by it', async () => {
    renderAdd({ repos: { preview: async () => apkPreview() } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview repository' });
    expect(screen.getByText(/each extension is checked against its own signer/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Index key fingerprint').textContent?.replace(/\s/g, '')).toBe(FINGERPRINT);
  });
});

describe('the install sheet for an Android extension (J8.2)', () => {
  const sheet = (plan = apkPlan(), onInstall: () => void = noop) => renderWithCore(<InstallSheet plan={plan} installing={false} onInstall={onInstall} onCancel={noop} />);

  it('says the extension is Android code that runs outside the sandbox', () => {
    sheet();
    const dialog = screen.getByRole('dialog', { name: 'Install Example Source' });
    expect(within(dialog).getByText('Android extension')).toBeInTheDocument();
    expect(within(dialog).getByText(/runs as android code on this device, outside the sandbox/i)).toBeInTheDocument();
  });

  it('shows the signer certificate fingerprint and the APK hash in full', () => {
    sheet();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Signer certificate fingerprint').textContent?.replace(/\s/g, '')).toBe(SIGNER);
    expect(within(dialog).getByLabelText('APK hash').textContent?.replace(/\s/g, '')).toBe(APK_HASH);
  });

  it('lists the Android permissions it declares and says Ostrel grants none', () => {
    sheet();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('android.permission.INTERNET')).toBeInTheDocument();
    expect(within(dialog).getByText('android.permission.WAKE_LOCK')).toBeInTheDocument();
    expect(within(dialog).getByText(/ostrel grants none of them/i)).toBeInTheDocument();
  });

  it('does not pretend it is limited to a list of sites', () => {
    sheet();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('It can contact')).toBeNull();
    expect(within(dialog).getByText(/not limited to a list of sites/i)).toBeInTheDocument();
  });

  it('Install stays disabled until the not-sandboxed notice is ticked, then calls onInstall once', async () => {
    const onInstall = vi.fn();
    sheet(apkPlan(), onInstall);
    const install = screen.getByRole('button', { name: 'Install' });
    expect(install).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand this code is not sandboxed' }));
    expect(install).toBeEnabled();
    await userEvent.click(install);
    expect(onInstall).toHaveBeenCalledTimes(1);
  });

  it('a jvm plan always asks for the tick, whatever its trust tier says', () => {
    sheet(apkPlan({ trustTier: 'sandboxed' }));
    expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
  });

  it('a jvm plan without a signer or hash cannot be installed from this screen', () => {
    sheet(apkPlan({ signerSha256: undefined }));
    expect(screen.getByRole('alert')).toHaveTextContent(/signer/i);
    expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
    expect(screen.getByLabelText('Signer certificate fingerprint')).toHaveTextContent('Not available');
  });

  it('a JavaScript plan shows none of this', () => {
    renderWithCore(<InstallSheet plan={installPlan()} installing={false} onInstall={noop} onCancel={noop} />);
    expect(screen.queryByText('Android extension')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Install' })).toBeEnabled();
  });
});

describe('the backend badge on a source row (J8.1)', () => {
  function renderList(sources: ReturnType<typeof sourceInfo>[]) {
    return renderWithCore(
      <Routes>
        <Route path="/browse" element={<SourcesList />} />
      </Routes>,
      { path: '/browse', overrides: { sources: { listSources: async () => sources, checkUpdates: async () => [], list: async () => [pkgRow()] } } as never },
    );
  }

  it('marks an Android extension source', async () => {
    renderList([sourceInfo({ id: 71, name: 'Android One', backend: 'jvm' })]);
    expect(await screen.findByText('Android extension')).toBeInTheDocument();
  });

  it('marks no JavaScript source, with the backend set or absent', async () => {
    renderList([sourceInfo({ id: 70, name: 'Script One', backend: 'js' }), sourceInfo({ id: 72, name: 'Script Two' })]);
    await screen.findByText('Script One');
    expect(screen.queryByText('Android extension')).toBeNull();
  });
});

describe('specific error messages and the address hint (J8.1)', () => {
  const coreError = (name: string, userMessage: string | undefined, text = 'ApkIndexError: a legacy repository address must end in /index.min.json (https://leak.example.invalid/x)') => Object.assign(new Error(text), { name, ...(userMessage ? { userMessage } : {}) });

  async function previewWith(error: Error, kind: 'catalog' | 'apk' = 'apk') {
    renderAdd({ repos: { preview: async () => Promise.reject(error) } });
    if (kind === 'apk') await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    return screen.findByRole('alert');
  }

  it('shows the message core supplied, and none of the technical text', async () => {
    const alert = await previewWith(coreError('ApkIndexError', 'That address should end in index.min.json.'));
    expect(alert).toHaveTextContent('That address should end in index.min.json.');
    expect(alert.textContent).not.toContain('leak.example.invalid');
    expect(alert.textContent).not.toContain('ApkIndexError');
    expect(alert.textContent).not.toMatch(/Something went wrong/);
  });

  it('an unknown error with no message is the generic text only', async () => {
    const alert = await previewWith(coreError('ApkIndexError', undefined));
    expect(alert).toHaveTextContent('Something went wrong. Try again.');
    expect(alert.textContent).not.toContain('leak.example.invalid');
  });

  it('a failed add on the preview screen shows core\'s message too', async () => {
    renderAdd({ repos: { preview: async () => apkPreview(), add: async () => Promise.reject(coreError('RepoExistsError', 'You already added this repository.')) } });
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand this code is not sandboxed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You already added this repository.');
  });

  it('the Android repository type hints at the usual address ending, and the signed catalog type does not', async () => {
    renderAdd();
    expect(screen.queryByText('Paste the repository address, usually ending in index.min.json')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Android extensions' }));
    expect(screen.getByText('Paste the repository address, usually ending in index.min.json')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Signed catalog' }));
    expect(screen.queryByText('Paste the repository address, usually ending in index.min.json')).toBeNull();
  });
});

