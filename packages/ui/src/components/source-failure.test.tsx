import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore } from '../testing/test-utils';
import { ErrorState } from './ErrorState';
import { SourceInlineError } from './SourceInlineError';

afterEach(cleanup);
const sourceError = (message: string, code = 'SOURCE_ERROR') => Object.assign(new Error(message), { name: 'SourceError', code });
const prefs = (n: number) => ({ defs: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `K${i}`, type: 'text' as const })), values: {} });

describe('ErrorState for a source error', () => {
  it('keeps the plain title and shows the extension message under it as a quote, with Retry', async () => {
    const onRetry = vi.fn();
    renderWithCore(<ErrorState error={sourceError('Set Tachidesk server url in extension settings')} sourceId={7} onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'The source had a problem' })).toBeInTheDocument();
    const quote = alert.querySelector('blockquote');
    expect(quote?.textContent).toBe('Set Tachidesk server url in extension settings');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows "Open source settings" to the settings screen when the message speaks of settings', () => {
    renderWithCore(<ErrorState error={sourceError('Set Tachidesk server url in extension settings')} sourceId={7} onRetry={() => undefined} />);
    expect(screen.getByRole('link', { name: 'Open source settings' })).toHaveAttribute('href', '/browse/source/7/settings');
  });

  it('shows no settings button without a source to open', () => {
    renderWithCore(<ErrorState error={sourceError('Set the url in settings')} onRetry={() => undefined} />);
    expect(screen.queryByRole('link', { name: 'Open source settings' })).toBeNull();
  });

  it('shows the button when the source has settings, even if the message does not speak of them', async () => {
    renderWithCore(<ErrorState error={sourceError('HTTP error 401')} sourceId={7} onRetry={() => undefined} />, { overrides: { sources: { preferences: async () => prefs(2) } } });
    expect(await screen.findByRole('link', { name: 'Open source settings' })).toBeInTheDocument();
  });

  it('shows no button for a source without settings', async () => {
    renderWithCore(<ErrorState error={sourceError('HTTP error 401')} sourceId={7} onRetry={() => undefined} />, { overrides: { sources: { preferences: async () => prefs(0) } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('link', { name: 'Open source settings' })).toBeNull();
  });

  it('never shows addresses or paths from the message', () => {
    const { container } = renderWithCore(<ErrorState error={sourceError('Cannot reach https://my.example.invalid/api at /data/x/y')} sourceId={7} onRetry={() => undefined} />);
    expect(container.textContent).not.toMatch(/example\.invalid|\/data/);
  });

  it('a source error with no readable message falls back to the generic text', () => {
    renderWithCore(<ErrorState error={sourceError('technical', 'NO_METHOD')} sourceId={7} onRetry={() => undefined} />);
    expect(screen.getByRole('alert').querySelector('blockquote')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The source had a problem');
  });
});

describe('ErrorState when the app refused the request', () => {
  it.each([
    ['BLOCKED_PRIVATE', /private network and is blocked for Android extensions/],
    ['INSECURE_ADDRESS', /not https, and iOS blocks it/],
    ['BLOCKED_STRICT', /not on the allowed list in strict mode/],
  ])('%s says why in a plain sentence', (code, sentence) => {
    renderWithCore(<ErrorState error={sourceError('Unable to resolve host', code)} sourceId={7} onRetry={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByRole('alert').querySelector('blockquote')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('strict mode offers the settings, a private address does not', () => {
    renderWithCore(<ErrorState error={sourceError('x', 'BLOCKED_STRICT')} sourceId={7} onRetry={() => undefined} />);
    expect(screen.getByRole('link', { name: 'Open source settings' })).toHaveAttribute('href', '/browse/source/7/settings');
    cleanup();
    renderWithCore(<ErrorState error={sourceError('x', 'BLOCKED_PRIVATE')} sourceId={7} onRetry={() => undefined} />);
    expect(screen.queryByRole('link', { name: 'Open source settings' })).toBeNull();
  });
});

describe('SourceInlineError (detail and reader)', () => {
  it('shows the extension message as a quote with the generic line above it, Retry and the settings button', async () => {
    const onRetry = vi.fn();
    renderWithCore(<SourceInlineError error={sourceError('Set Tachidesk server url in extension settings')} sourceId={7} onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The source had a problem');
    expect(alert.querySelector('blockquote')?.textContent).toBe('Set Tachidesk server url in extension settings');
    expect(within(alert).getByRole('link', { name: 'Open source settings' })).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('is the same plain inline error as before for any other error', () => {
    renderWithCore(<SourceInlineError error={new TypeError('x')} onRetry={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.getByRole('alert').querySelector('blockquote')).toBeNull();
  });

  it('says why when the app refused the request', () => {
    renderWithCore(<SourceInlineError error={sourceError('x', 'INSECURE_ADDRESS')} onRetry={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This address is not https, and iOS blocks it.');
  });
});

describe('when the Android runtime was stopped or lost', () => {
  const lost = () => sourceError('Close and reopen Ostrel to use Android extensions.', 'RESTART_NEEDED');
  it('the error screen says to close and reopen the app, not "The source had a problem"', () => {
    renderWithCore(<ErrorState error={lost()} sourceId={7} onRetry={() => undefined} />);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Android extensions stopped' })).toBeInTheDocument();
    expect(within(alert).getByText('Close and reopen Ostrel to use Android extensions.')).toBeInTheDocument();
    expect(screen.queryByText('The source had a problem')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open source settings' })).toBeNull();
  });
  it('the inline error says the same sentence', () => {
    renderWithCore(<SourceInlineError error={lost()} sourceId={7} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Close and reopen Ostrel to use Android extensions.');
  });
});
