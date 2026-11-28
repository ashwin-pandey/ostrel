import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createLibraryService } from '../library/library-service';

const KEY = 'a'.repeat(64);
const HOST = 'img.example.invalid';
const PNG = Uint8Array.from({ length: 400 }, (_, i) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][i] ?? 7);

async function setup(maxBytes = 1_000) {
  const ports = createFakePorts();
  const core = await createCore(ports, { imageCacheBytes: maxBytes });
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec(
    "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (1,1,'p',1,1,?,'safe',?,?,?,1,1)",
    ['c'.repeat(64), JSON.stringify([HOST]), JSON.stringify(['net']), KEY],
  );
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  ports.http.route(
    (r) => r.url.host === HOST,
    async (r) => {
      if (r.saveTo) await ports.files.write(r.saveTo, PNG);
      return { status: 200, headers: {}, body: new Uint8Array() };
    },
  );
  const cover = (n: number) => `https://${HOST}/cover/${n}.png`;
  const add = async (n: number) => {
    const m = await core.library.upsertFromSource(1, { key: `s${n}`, title: `S${n}`, coverUrl: cover(n) });
    await core.library.setInLibrary(m.id, true);
    return m;
  };
  const fill = async (ns: number[]) => {
    for (const n of ns) {
      await ports.clock.advance(10);
      await core.images.load({ sourceId: 1, url: `https://${HOST}/page/${n}.png` });
    }
  };
  return { ports, core, add, cover, fill, db };
}

describe('library covers are pinned in the image cache', () => {
  it('covers of library series are pinned and survive eviction', async () => {
    const { core, ports, add, cover, fill } = await setup();
    await core.images.load({ sourceId: 1, url: cover(1) });
    await add(1);
    await fill([1, 2, 3, 4, 5]); // far beyond the cap
    const before = ports.http.calls.length;
    await core.images.load({ sourceId: 1, url: cover(1) });
    expect(ports.http.calls.length).toBe(before); // still cached
  });

  it('a cover that was never loaded is pinned as soon as it is', async () => {
    const { core, ports, add, cover, fill } = await setup();
    await add(1);
    await core.images.load({ sourceId: 1, url: cover(1) });
    await fill([1, 2, 3, 4, 5]);
    const before = ports.http.calls.length;
    await core.images.load({ sourceId: 1, url: cover(1) });
    expect(ports.http.calls.length).toBe(before);
  });

  it('removing a series from the library unpins its cover', async () => {
    const { core, ports, add, cover, fill, db } = await setup();
    const m = await add(1);
    await core.images.load({ sourceId: 1, url: cover(1) });
    await core.library.setInLibrary(m.id, false);
    expect((await db.query('SELECT 1 FROM image_pin')).length).toBe(0);
    await fill([1, 2, 3, 4, 5]);
    const before = ports.http.calls.length;
    await core.images.load({ sourceId: 1, url: cover(1) });
    expect(ports.http.calls.length).toBe(before + 1); // evicted like any other image
  });

  it('a series without a cover is added and removed without error', async () => {
    const { core } = await setup();
    const m = await core.library.upsertFromSource(1, { key: 'nocover', title: 'No cover' });
    await core.library.setInLibrary(m.id, true);
    await core.library.setInLibrary(m.id, false);
  });

  it('a pin that fails never fails the library change', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    const failing = { pin: async () => Promise.reject(new Error('pin down')) };
    const library = createLibraryService(ports, { images: failing });
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
    await ports.db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), KEY]);
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    const m = await library.upsertFromSource(1, { key: 'x', title: 'X', coverUrl: `https://${HOST}/c.png` });
    await library.setInLibrary(m.id, true);
    expect((await ports.db.query<{ in_library: number }>('SELECT in_library FROM manga WHERE id = ?', [m.id]))[0]?.in_library).toBe(1);
  });
});
