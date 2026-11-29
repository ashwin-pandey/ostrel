import { SandboxError, SandboxMemory, SandboxTimeout } from '@ostrel/source-runtime';
import { describe, expect, it } from 'vitest';
import { ImageError } from '../images/errors';
import { GatewayError } from '../net/errors';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError } from '../ports';
import { RepoFetchError, RepoKeyChangedError, SourceDisabledError, SourceError, SourceResultError } from '../sources/errors';
import { classifyError } from './connectivity';

describe('classifyError', () => {
  it('maps each known error to its class', () => {
    expect(classifyError(new HttpTimeoutError())).toBe('timeout');
    expect(classifyError(new SandboxTimeout('x'))).toBe('timeout');
    expect(classifyError(new BlockedAddressError())).toBe('blocked');
    expect(classifyError(new GatewayError('DOMAIN', 'x'))).toBe('blocked');
    expect(classifyError(new GatewayError('PERMISSION', 'x'))).toBe('blocked');
    expect(classifyError(new RepoKeyChangedError())).toBe('blocked'); // the app refuses the call itself
    expect(classifyError(new GatewayError('BUDGET_REQUESTS', 'x'))).toBe('source');
    expect(classifyError(new SourceResultError('bad'))).toBe('source');
    expect(classifyError(new SourceError('boom'))).toBe('source');
    expect(classifyError(new SandboxMemory('x'))).toBe('source');
    expect(classifyError(new SandboxError('x'))).toBe('source');
    expect(classifyError(new SourceDisabledError())).toBe('source');
    expect(classifyError(new BodyTooLargeError())).toBe('source');
    expect(classifyError(new ImageError('NOT_AN_IMAGE', 'x'))).toBe('source');
  });

  it('recognises a lost connection as offline', () => {
    expect(classifyError(new RepoFetchError('NETWORK', 'down'))).toBe('offline');
    expect(classifyError(Object.assign(new Error('getaddrinfo ENOTFOUND h.example.invalid'), { code: 'ENOTFOUND' }))).toBe('offline');
    expect(classifyError(Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }))).toBe('offline');
    expect(classifyError(Object.assign(new Error('x'), { code: 'ENETUNREACH' }))).toBe('offline');
    expect(classifyError(new TypeError('Failed to fetch'))).toBe('offline');
    expect(classifyError(new Error('The Internet connection appears to be offline.'))).toBe('offline');
  });

  it('sees through a wrapped cause', () => {
    expect(classifyError(new SourceError('wrapped', { cause: new HttpTimeoutError() }))).toBe('timeout');
    expect(classifyError(new Error('outer', { cause: new BlockedAddressError() }))).toBe('blocked');
  });

  it('falls back to unknown, never throws on odd values', () => {
    expect(classifyError(new Error('who knows'))).toBe('unknown');
    expect(classifyError(null)).toBe('unknown');
    expect(classifyError(undefined)).toBe('unknown');
    expect(classifyError('text')).toBe('unknown');
    const loop: { cause?: unknown } = {};
    loop.cause = loop;
    expect(classifyError(Object.assign(new Error('loop'), loop))).toBe('unknown');
  });
});
