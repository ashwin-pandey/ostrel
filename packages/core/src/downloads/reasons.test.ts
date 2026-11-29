import { describe, expect, it } from 'vitest';
import { GatewayError } from '../net/errors';
import { HttpTimeoutError } from '../ports';
import { SourceDisabledError, SourceError, SourceResultError } from '../sources/errors';
import { setupDownloads as setup } from '../testing/download-harness';
import { badPageReason, REASON } from './reasons';

const SECRET = 'SECRET-token https://private.example.invalid/api?key=abc at index.js:42';
const PLAIN = new Set<string>(Object.values(REASON));
const isPlain = (text: string | null) => text !== null && (PLAIN.has(text) || /^Page \d+ is not a usable image$/.test(text));

describe('DownloadItem.error is a plain reason, never raw text', () => {
  const failures: [string, () => Error][] = [
    ['a source script error', () => new SourceError(SECRET, { code: 'SOURCE_ERROR' })],
    ['an invalid source result', () => new SourceResultError(SECRET)],
    ['a gateway refusal', () => new GatewayError('DOMAIN', SECRET)],
    ['a timeout', () => new HttpTimeoutError(SECRET)],
    ['no connection', () => Object.assign(new Error(SECRET), { code: 'ENOTFOUND' })],
    ['an unexpected error', () => new Error(SECRET)],
    ['a disabled source', () => new SourceDisabledError(SECRET)],
  ];

  it.each(failures)('%s: the reason is fixed text, and the detail goes only to the log', async (_name, make) => {
    const logs: string[] = [];
    const t = await setup({ log: (m) => logs.push(m) });
    const [c] = (await t.addChapters(1, 1)) as [number];
    t.pageErrors.set(c, make());
    await t.svc.enqueue([c]);
    await t.until(t.isFailed(c), 5000); // retryable ones wait 2 s, 10 s and 30 s on the fake clock
    const item = (await t.svc.list())[0];
    expect(isPlain(item?.error ?? null), item?.error ?? 'null').toBe(true);
    expect(JSON.stringify(item)).not.toContain('SECRET');
    expect(JSON.stringify(item)).not.toContain('private.example.invalid');
    expect(logs.some((l) => l.includes('SECRET') && l.includes(`chapter ${c}`))).toBe(true);
  });

  it('bad images, http statuses and a bad page list map to fixed reasons too', async () => {
    const t = await setup();
    const [a] = (await t.addChapters(1, 1)) as [number];
    const [b] = (await t.addChapters(2, 1)) as [number];
    const [c] = (await t.addChapters(3, 1)) as [number];
    t.pageCount.set(a, 1);
    t.pageCount.set(b, 1);
    t.pagesOf.set(c, [{ url: 'http://img3.example.invalid/c1/1.png' }]);
    t.setAnswer((chapterId) => (chapterId === a ? { body: new TextEncoder().encode('<html>SECRET</html>') } : { status: 403 }));
    await t.svc.enqueue([a, b, c]);
    await t.until(async () => (await t.svc.list()).every((i) => i.state === 'failed'));
    const by = new Map((await t.svc.list()).map((i) => [i.chapterId, i.error]));
    expect(by.get(a)).toBe(badPageReason(1));
    expect(by.get(b)).toBe(REASON.REFUSED);
    expect(by.get(c)).toBe(REASON.BAD_PAGE_LIST);
  });

  it('every reason is short and has no address or code in it', () => {
    for (const text of Object.values(REASON)) {
      expect(text.length).toBeLessThan(60);
      expect(text).not.toMatch(/https?:|[A-Z_]{4,}\b|\//);
    }
  });
});
