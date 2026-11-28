import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { FINGERPRINT, NOTICE, preview, renderWithCore, repo } from '../../testing/test-utils';
import { AddRepository } from './AddRepository';
import { RepoPreview } from './RepoPreview';

const field = () => screen.getByLabelText('Index URL') as HTMLInputElement;

function renderAdd(overrides = {}) {
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/add" element={<AddRepository />} />
      <Route path="/browse/repositories/:repoId" element={<p>repo screen</p>} />
    </Routes>,
    { path: '/browse/repositories/add', overrides },
  );
}

describe('AddRepository', () => {
  it('the URL field has no placeholder, no default value, no datalist and no autofill', () => {
    const { container } = renderAdd();
    const f = field();
    expect(f).not.toHaveAttribute('placeholder');
    expect(f.value).toBe('');
    expect(f).not.toHaveAttribute('list');
    expect(container.querySelector('datalist')).toBeNull();
    expect(f).toHaveAttribute('autocomplete', 'off');
    expect(f).toHaveAttribute('autocapitalize', 'none');
    expect(f).toHaveAttribute('spellcheck', 'false');
  });

  it('Preview is disabled for an empty, a non-https and a malformed address', async () => {
    renderAdd();
    const button = screen.getByRole('button', { name: 'Preview' });
    expect(button).toBeDisabled();
    await userEvent.type(field(), 'http://repo.example.invalid/x');
    expect(button).toBeDisabled();
    await userEvent.clear(field());
    await userEvent.type(field(), 'not a url');
    expect(button).toBeDisabled();
    await userEvent.clear(field());
    await userEvent.type(field(), 'https://');
    expect(button).toBeDisabled();
    await userEvent.clear(field());
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    expect(button).toBeEnabled();
  });

  it('Preview sends the trimmed address to core and shows the preview screen', async () => {
    const previewFn = vi.fn(async () => preview());
    renderAdd({ repos: { preview: previewFn } });
    await userEvent.type(field(), '  https://repo.example.invalid/x  ');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('heading', { name: 'Preview repository' })).toBeInTheDocument();
    expect(previewFn).toHaveBeenCalledWith('https://repo.example.invalid/x');
  });

  it('a failed preview shows a readable message and stays on the form', async () => {
    const boom = Object.assign(new Error('internal detail https://leak.example.invalid'), { name: 'RepoFetchError' });
    renderAdd({ repos: { preview: async () => Promise.reject(boom) } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be reached/i);
    expect(screen.getByRole('alert').textContent).not.toContain('leak.example.invalid');
    expect(field()).toBeInTheDocument();
  });

  it('adding calls core with the acknowledgement, then opens the new repository', async () => {
    const add = vi.fn(async () => repo({ id: 5 }));
    renderAdd({ repos: { preview: async () => preview(), add } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(await screen.findByText('repo screen')).toBeInTheDocument();
    expect(add).toHaveBeenCalledWith('https://repo.example.invalid/x', { understood: true });
  });

  it('going back from the preview does not keep the ticked box', async () => {
    renderAdd({ repos: { preview: async () => preview() } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('checkbox', { name: 'I understand' })).not.toBeChecked();
  });

  it('writes nothing when only previewing (add is never called)', async () => {
    const add = vi.fn();
    renderAdd({ repos: { preview: async () => preview(), add } });
    await userEvent.type(field(), 'https://repo.example.invalid/x');
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview repository' });
    expect(add).not.toHaveBeenCalled();
  });
});

describe('AddRepository default', () => {
  it('opens empty and fetches nothing when no address was handed over (the prefill from a restored backup is tested with Backup)', async () => {
    const preview = vi.fn();
    renderWithCore(
      <Routes>
        <Route path="/browse/repositories/add" element={<AddRepository />} />
      </Routes>,
      { path: '/browse/repositories/add', overrides: { repos: { preview } } },
    );
    expect(field().value).toBe('');
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('RepoPreview', () => {
  const noop = () => undefined;

  it('Add stays disabled until "I understand" is ticked', async () => {
    renderWithCore(<RepoPreview preview={preview()} adding={false} onAdd={noop} onBack={noop} />);
    const add = screen.getByRole('button', { name: 'Add repository' });
    expect(add).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    expect(add).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    expect(add).toBeDisabled();
  });

  it('shows the exact notice text from core', () => {
    renderWithCore(<RepoPreview preview={preview()} adding={false} onAdd={noop} onBack={noop} />);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('shows name, host, source counts by warning and the full key fingerprint to be pinned', () => {
    renderWithCore(<RepoPreview preview={preview()} adding={false} onAdd={noop} onBack={noop} />);
    expect(screen.getByRole('heading', { name: 'My Repo' })).toBeInTheDocument();
    expect(screen.getByText('repo.example.invalid')).toBeInTheDocument();
    expect(screen.getByText('12 sources')).toBeInTheDocument();
    expect(screen.getByText('2 mixed')).toBeInTheDocument();
    expect(screen.getByText('1 NSFW')).toBeInTheDocument();
    const fp = screen.getByLabelText('Signing key fingerprint');
    expect(fp.textContent?.replace(/\s/g, '')).toBe(FINGERPRINT);
    expect(fp.textContent).toMatch(/^9a3f c21e 77b0 4d58/);
  });

  it('hides the mixed and NSFW chips when there are none', () => {
    renderWithCore(<RepoPreview preview={preview({ warningCounts: { safe: 12, mixed: 0, nsfw: 0 } })} adding={false} onAdd={noop} onBack={noop} />);
    expect(screen.queryByText(/mixed/)).toBeNull();
    expect(screen.queryByText(/NSFW/)).toBeNull();
  });

  it('warns when the address redirected to another host', () => {
    renderWithCore(<RepoPreview preview={preview({ redirected: true, host: 'other.example.invalid', requestedHost: 'repo.example.invalid' })} adding={false} onAdd={noop} onBack={noop} />);
    const warn = screen.getByRole('note', { name: 'Address changed' });
    expect(within(warn).getByText(/other\.example\.invalid/)).toBeInTheDocument();
    expect(within(warn).getByText(/repo\.example\.invalid/)).toBeInTheDocument();
  });

  it('shows no redirect warning when the host is the one typed', () => {
    renderWithCore(<RepoPreview preview={preview()} adding={false} onAdd={noop} onBack={noop} />);
    expect(screen.queryByRole('note', { name: 'Address changed' })).toBeNull();
  });

  it('calls onAdd once and disables Add while adding', async () => {
    const onAdd = vi.fn();
    const { rerender } = renderWithCore(<RepoPreview preview={preview()} adding={false} onAdd={onAdd} onBack={noop} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I understand' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(onAdd).toHaveBeenCalledOnce();
    rerender(<RepoPreview preview={preview()} adding={true} onAdd={onAdd} onBack={noop} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Add repository|Adding/ })).toBeDisabled());
  });

  it('renders text from the repository as plain text, never as markup', () => {
    const { container } = renderWithCore(<RepoPreview preview={preview({ name: '<img src=x onerror=alert(1)>' })} adding={false} onAdd={noop} onBack={noop} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { name: '<img src=x onerror=alert(1)>' })).toBeInTheDocument();
  });
});
