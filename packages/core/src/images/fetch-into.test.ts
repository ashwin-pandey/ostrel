import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { unlimitedBudget } from '../net/budget';
import { createFakePorts } from '../testing/fakes';
import { createImageLoader } from './image-loader';

const KEY = 'a'.repeat(64);
const HOST = 'img.example.invalid';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const bytes = (head: number[], total: number) => Uint8Array.from({ length: total }, (_, i) => head[i] ?? 7);

async function setup(answer: () => { status?: number; body: Uint8Array }) {
  const ports = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (1,1,'p',1,1,?,'safe',?,?,?,1,1)", [
    'c'.repeat(64),
    JSON.stringify([HOST]),
    JSON.stringify(['net']),
    KEY,
  ]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  ports.http.route(
    (r) => r.url.host === HOST,
    async (r) => {
      const a = answer();
      if (r.saveTo) await ports.files.write(r.saveTo, a.body);
      return { status: a.status ?? 200, headers: {}, body: new Uint8Array() };
    },
  );
  const loader = createImageLoader(ports, { maxImageBytes: 1000 });
  const req = { sourceId: 1, url: `https://${HOST}/p/1` };
  return { ports, loader, req };
}

describe('ImageLoader.fetchInto', () => {
  it('saves next to the destination with the extension of the sniffed type and leaves no temp file', async () => {
    const { ports, loader, req } = await setup(() => ({ body: bytes(JPEG, 80) }));
    const out = await loader.fetchInto(req, 'downloads/1/2/0001');
    expect(out).toEqual({ path: 'downloads/1/2/0001.jpg', size: 80, mime: 'image/jpeg' });
    expect(await ports.files.list('downloads/1/2')).toEqual(['0001.jpg']);
    expect(ports.http.calls[0]?.saveTo).toBe('downloads/1/2/0001.partial');
  });

  it('uses the png extension for png data whatever the url says', async () => {
    const { loader, req } = await setup(() => ({ body: bytes(PNG, 40) }));
    expect((await loader.fetchInto({ ...req, url: `https://${HOST}/p/1.jpg` }, 'd/0003')).path).toBe('d/0003.png');
  });

  it('rejects HTML and an empty body with NOT_AN_IMAGE and removes the temp file', async () => {
    const html = await setup(() => ({ body: new TextEncoder().encode('<!DOCTYPE html><html>blocked</html>') }));
    await expect(html.loader.fetchInto(html.req, 'd/0001')).rejects.toMatchObject({ name: 'ImageError', code: 'NOT_AN_IMAGE' });
    expect(await html.ports.files.list('d')).toEqual([]);
    const empty = await setup(() => ({ body: new Uint8Array() }));
    await expect(empty.loader.fetchInto(empty.req, 'd/0001')).rejects.toMatchObject({ code: 'NOT_AN_IMAGE' });
  });

  it('rejects an image over the size limit with TOO_LARGE and removes the temp file', async () => {
    const { ports, loader, req } = await setup(() => ({ body: bytes(PNG, 1001) }));
    await expect(loader.fetchInto(req, 'd/0001')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(await ports.files.list('d')).toEqual([]);
  });

  it('a non-200 answer is BAD_STATUS and carries the status', async () => {
    const { ports, loader, req } = await setup(() => ({ status: 429, body: bytes(PNG, 40) }));
    await expect(loader.fetchInto(req, 'd/0001')).rejects.toMatchObject({ code: 'BAD_STATUS', status: 429 });
    expect(await ports.files.list('d')).toEqual([]);
  });

  it('does not register the file in the image cache', async () => {
    const { ports, loader, req } = await setup(() => ({ body: bytes(PNG, 40) }));
    await loader.fetchInto(req, 'd/0001');
    expect(await ports.db.query('SELECT * FROM image_cache')).toEqual([]);
    expect(await loader.usage()).toEqual({ bytes: 0, count: 0 });
  });

  it('stops when the signal is aborted and leaves nothing behind', async () => {
    const { ports, loader, req } = await setup(() => ({ body: bytes(PNG, 40) }));
    const ac = new AbortController();
    ac.abort();
    await expect(loader.fetchInto(req, 'd/0001', ac.signal)).rejects.toBeDefined();
    expect(await ports.files.list('d')).toEqual([]);
  });

  it('unlimitedBudget never throws', () => {
    const b = unlimitedBudget();
    for (let i = 0; i < 100_000; i++) b.chargeRequest();
    b.chargeBytes(Number.MAX_SAFE_INTEGER);
    b.chargeBytes(Number.MAX_SAFE_INTEGER);
    expect(() => b.chargeBytes(-1)).not.toThrow();
  });
});
