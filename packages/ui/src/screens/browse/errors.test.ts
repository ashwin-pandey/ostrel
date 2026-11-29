import {
  AlreadyInstalledError,
  BlockedAddressError,
  ConsentRequiredError,
  DowngradeError,
  NotTrustedError,
  PackageError,
  PackageHostError,
  PackageNotFoundError,
  PackageVerifyError,
  PkgNotFoundError,
  PlanConsumedError,
  RepoExistsError,
  RepoFetchError,
  RepoKeyChangedError,
  RepoNotFoundError,
  SourceDisabledError,
  SourceError,
  SourceNotFoundError,
  SourceResultError,
  UninstallBlockedError,
  UnsupportedSdkError,
  WrongContentTypeError,
} from '@ostrel/core';
import { describe, expect, it } from 'vitest';
import { describeError } from './errors';

const GENERIC = 'Something went wrong. Try again.';
const LEAK = 'https://secret.example.invalid/x';

// Every typed error a source or repository screen can get from core, built as core builds it. Each must read as its
// own plain sentence (not the generic fallback) and must never show the error's own text.
const CASES: [string, Error][] = [
  ['RepoExistsError', new RepoExistsError(LEAK)],
  ['RepoNotFoundError', new RepoNotFoundError(3)],
  ['RepoKeyChangedError', new RepoKeyChangedError(LEAK)],
  ['ConsentRequiredError', new ConsentRequiredError(LEAK)],
  ['RepoFetchError NETWORK', new RepoFetchError('NETWORK', LEAK)],
  ['RepoFetchError NOT_FOUND', new RepoFetchError('NOT_FOUND', LEAK)],
  ['RepoFetchError HTTP_STATUS', new RepoFetchError('HTTP_STATUS', LEAK)],
  ['RepoFetchError TOO_MANY_REDIRECTS', new RepoFetchError('TOO_MANY_REDIRECTS', LEAK)],
  ['RepoFetchError DOWNGRADE', new RepoFetchError('DOWNGRADE', LEAK)],
  ['PackageError', new PackageError('NOT_ZIP', LEAK)],
  ['PackageVerifyError HASH_MISMATCH', new PackageVerifyError('HASH_MISMATCH', LEAK)],
  ['PackageVerifyError BAD_SIGNATURE', new PackageVerifyError('BAD_SIGNATURE', LEAK)],
  ['PackageVerifyError MANIFEST_INVALID', new PackageVerifyError('MANIFEST_INVALID', LEAK)],
  ['PackageVerifyError MANIFEST_MISMATCH', new PackageVerifyError('MANIFEST_MISMATCH', LEAK)],
  ['PackageNotFoundError', new PackageNotFoundError(LEAK)],
  ['PackageHostError', new PackageHostError(LEAK)],
  ['UnsupportedSdkError', new UnsupportedSdkError(9)],
  ['DowngradeError', new DowngradeError(LEAK)],
  ['AlreadyInstalledError', new AlreadyInstalledError(LEAK)],
  ['PlanConsumedError', new PlanConsumedError(LEAK)],
  ['NotTrustedError', new NotTrustedError(LEAK)],
  ['UninstallBlockedError', new UninstallBlockedError(4)],
  ['PkgNotFoundError', new PkgNotFoundError(3)],
  ['SourceNotFoundError', new SourceNotFoundError(3)],
  ['SourceDisabledError', new SourceDisabledError(LEAK)],
  ['WrongContentTypeError', new WrongContentTypeError('getPages', 'novel')],
  ['SourceError', new SourceError(LEAK)],
  ['SourceResultError', new SourceResultError(LEAK)],
  ['BlockedAddressError', new BlockedAddressError('10.0.0.1')],
];

describe('describeError', () => {
  it.each(CASES)('%s has its own message and never shows the error text', (_label, error) => {
    const message = describeError(error);
    expect(message).not.toBe(GENERIC);
    expect(message).not.toContain('secret.example.invalid');
    expect(message).not.toContain('10.0.0.1');
    expect(message.endsWith('.')).toBe(true);
  });

  it('different failures of one error class read differently when the code changes the advice', () => {
    expect(describeError(new PackageVerifyError('HASH_MISMATCH', 'x'))).not.toBe(describeError(new PackageVerifyError('BAD_SIGNATURE', 'x')));
    expect(describeError(new RepoFetchError('NETWORK', 'x'))).not.toBe(describeError(new RepoFetchError('NOT_FOUND', 'x')));
  });

  it('a verification failure says nothing was installed', () => {
    expect(describeError(new PackageVerifyError('HASH_MISMATCH', 'x'))).toMatch(/nothing was installed/i);
    expect(describeError(new PackageVerifyError('BAD_SIGNATURE', 'x'))).toMatch(/nothing was installed/i);
  });

  it('a revoked source says how to get it back, and a blocked uninstall says why', () => {
    expect(describeError(new NotTrustedError())).toMatch(/install it again/i);
    expect(describeError(new UninstallBlockedError(2))).toMatch(/library/i);
  });

  it('unknown errors, plain strings and errors that crossed a bridge (name only) still read safely', () => {
    expect(describeError(new Error(LEAK))).toBe(GENERIC);
    expect(describeError('boom')).toBe(GENERIC);
    expect(describeError(undefined)).toBe(GENERIC);
    const crossed = Object.assign(new Error(LEAK), { name: 'PackageVerifyError', code: 'BAD_SIGNATURE' });
    expect(describeError(crossed)).toMatch(/nothing was installed/i);
  });
});

describe('describeError with a message from core (userMessage)', () => {
  const withMessage = (name: string, userMessage: unknown, text = 'technical detail https://leak.example.invalid/x') => Object.assign(new Error(text), { name, userMessage });

  it('shows the plain-English message core supplied, never the error text', () => {
    const msg = describeError(withMessage('ApkIndexError', 'That address should end in index.min.json.'));
    expect(msg).toBe('That address should end in index.min.json.');
    expect(msg).not.toContain('leak.example.invalid');
  });

  it('prefers it over the generic text for a known name and over the per-code advice', () => {
    expect(describeError(withMessage('RepoFetchError', 'No repository was found there.'))).toBe('No repository was found there.');
    expect(describeError(Object.assign(withMessage('PackageVerifyError', 'Custom.'), { code: 'HASH_MISMATCH' }))).toBe('Custom.');
  });

  it('falls back to the existing text when the message is missing, empty, not text, or not plain', () => {
    expect(describeError(withMessage('RepoExistsError', undefined))).toBe('This repository is already added.');
    expect(describeError(withMessage('RepoExistsError', ''))).toBe('This repository is already added.');
    expect(describeError(withMessage('RepoExistsError', 42))).toBe('This repository is already added.');
    expect(describeError(withMessage('RepoExistsError', 'line one\nline two'))).toBe('This repository is already added.');
    expect(describeError(withMessage('RepoExistsError', 'x'.repeat(400)))).toBe('This repository is already added.');
  });

  it('an unknown error with no message is still the generic text', () => {
    expect(describeError(withMessage('SomethingNew', undefined))).toBe('Something went wrong. Try again.');
    expect(describeError('plain string')).toBe('Something went wrong. Try again.');
  });
});

