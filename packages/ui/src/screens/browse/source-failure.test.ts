import { describe, expect, it } from 'vitest';
import { describeSourceFailure } from './source-failure';

const quoteOf = (e: unknown) => {
  const f = describeSourceFailure(e);
  return f?.kind === 'extension' ? f.quote : undefined;
};
const sourceError = (message: string, code = 'SOURCE_ERROR') => Object.assign(new Error(message), { name: 'SourceError', code });

describe('describeSourceFailure: the extension own message', () => {
  it('quotes the message of a source error and notices that it speaks of settings', () => {
    expect(describeSourceFailure(sourceError('Set Tachidesk server url in extension settings'))).toEqual({
      kind: 'extension',
      quote: 'Set Tachidesk server url in extension settings',
      mentionsSettings: true,
    });
  });

  it('a message that does not speak of settings says so', () => {
    expect(describeSourceFailure(sourceError('Unable to resolve host'))).toMatchObject({ kind: 'extension', quote: 'Unable to resolve host', mentionsSettings: false });
  });

  it('keeps one plain line: the first, without addresses, paths or token-like runs', () => {
    const q = quoteOf(sourceError(`Could not load https://host.example.invalid/api/v1?key=1 from /data/user/0/app/files/x\n    at java.lang.Thread.run\n${'ab'.repeat(30)}`));
    expect(q).toBe('Could not load from');
    expect(quoteOf(sourceError(`Bad key ${'ab'.repeat(20)} given`))).toBe('Bad key given');
  });

  it('drops a leading Java exception class name and keeps what it said', () => {
    expect(quoteOf(sourceError('java.net.UnknownHostException: Unable to resolve host'))).toBe('Unable to resolve host');
    expect(quoteOf(sourceError('eu.kanade.tachiyomi.source.online.HttpException: HTTP error 503'))).toBe('HTTP error 503');
  });

  it('is at most 200 characters, ending in an ellipsis when cut', () => {
    const q = quoteOf(sourceError('word '.repeat(80))) ?? '';
    expect(q.length).toBeLessThanOrEqual(200);
    expect(q.endsWith('…')).toBe(true);
  });

  it('has nothing to say when nothing readable is left, or for core own source errors', () => {
    expect(describeSourceFailure(sourceError('https://only.example.invalid/x'))).toBeNull();
    expect(describeSourceFailure(sourceError('   \n  '))).toBeNull();
    for (const code of ['NO_METHOD', 'PACKAGE_MISSING', 'BUDGET_REQUESTS', 'BUDGET_BYTES']) expect(describeSourceFailure(sourceError('technical text', code))).toBeNull();
  });

  it('knows an error that crossed a bridge and lost its class, and one wrapped as a cause', () => {
    expect(quoteOf(Object.assign(new Error('Open the settings first'), { name: 'SourceError', code: 'SOURCE_ERROR' }))).toBe('Open the settings first');
    expect(quoteOf(new Error('wrapper', { cause: sourceError('Set the server in settings') }))).toBe('Set the server in settings');
  });

  it('ignores errors that are not source errors', () => {
    expect(describeSourceFailure(new TypeError('x is not a function'))).toBeNull();
    expect(describeSourceFailure('plain string')).toBeNull();
    expect(describeSourceFailure(null)).toBeNull();
  });
});

describe('describeSourceFailure: the app refused the request', () => {
  it.each([
    ['BLOCKED_PRIVATE', 'This address is on a private network and is blocked for Android extensions.', false],
    ['INSECURE_ADDRESS', 'This address is not https, and iOS blocks it.', false],
    ['BLOCKED_STRICT', 'This site is not on the allowed list in strict mode.', true],
    ['DOWNGRADE', 'This site redirected to an address that is not https, so the request was stopped.', false],
  ])('%s reads as a plain sentence, not as the extension message', (code, sentence, settingsHelps) => {
    expect(describeSourceFailure(sourceError('Unable to resolve host', code))).toEqual({ kind: 'policy', sentence, settingsHelps });
  });

  it('the refusal wins over the vague message of the extension', () => {
    expect(describeSourceFailure(sourceError('Set the server url in settings', 'BLOCKED_PRIVATE'))?.kind).toBe('policy');
  });
});

describe('describeSourceFailure: the Android runtime was stopped or lost', () => {
  const lost = () => sourceError('Close and reopen Ostrel to use Android extensions.', 'RESTART_NEEDED');
  it('says plainly to close and reopen the app, under its own title', () => {
    expect(describeSourceFailure(lost())).toEqual({ kind: 'policy', sentence: 'Close and reopen Ostrel to use Android extensions.', title: 'Android extensions stopped', settingsHelps: false });
  });
  it('is found through a wrapping cause, and wins over the extension message', () => {
    expect(describeSourceFailure(Object.assign(new Error('outer'), { cause: lost() }))).toMatchObject({ kind: 'policy', title: 'Android extensions stopped' });
  });
});
