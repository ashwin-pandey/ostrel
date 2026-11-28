import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createCategoryService } from './categories';

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  return { ports, db: ports.db, categories: createCategoryService(ports) };
}

describe('CategoryService', () => {
  it('starts empty: nothing is seeded', async () => {
    const { categories } = await setup();
    expect(await categories.list()).toEqual([]);
  });

  it('create appends in order and trims the name', async () => {
    const { categories } = await setup();
    const a = await categories.create('  Reading ');
    const b = await categories.create('Plan to read');
    expect(a).toMatchObject({ name: 'Reading', hidden: false });
    expect(b.sort).toBeGreaterThan(a.sort);
    expect((await categories.list()).map((c) => c.name)).toEqual(['Reading', 'Plan to read']);
  });

  it('create rejects a duplicate name, ignoring case and surrounding spaces', async () => {
    const { categories } = await setup();
    await categories.create('Reading');
    await expect(categories.create('Reading')).rejects.toThrow(/exists/i);
    await expect(categories.create(' reading ')).rejects.toThrow(/exists/i);
    expect(await categories.list()).toHaveLength(1);
  });

  it('create rejects an empty name', async () => {
    const { categories } = await setup();
    await expect(categories.create('   ')).rejects.toThrow(/name/i);
  });

  it('rename changes the name, allows a case-only change, and rejects a clash', async () => {
    const { categories } = await setup();
    const a = await categories.create('Reading');
    await categories.create('Done');
    await categories.rename(a.id, 'READING');
    expect((await categories.list())[0]?.name).toBe('READING');
    await expect(categories.rename(a.id, 'done')).rejects.toThrow(/exists/i);
    await expect(categories.rename(999, 'X')).rejects.toThrow(/999/);
  });

  it('reorder rewrites sort in the given order', async () => {
    const { categories } = await setup();
    const a = await categories.create('A');
    const b = await categories.create('B');
    const c = await categories.create('C');
    await categories.reorder([c.id, a.id, b.id]);
    const list = await categories.list();
    expect(list.map((x) => x.name)).toEqual(['C', 'A', 'B']);
    expect(list.map((x) => x.sort)).toEqual([0, 1, 2]);
  });

  it('reorder rejects ids that are not all categories, with duplicates, or unknown ids, and changes nothing', async () => {
    const { categories } = await setup();
    const a = await categories.create('A');
    const b = await categories.create('B');
    await expect(categories.reorder([a.id])).rejects.toThrow(/categor/i);
    await expect(categories.reorder([a.id, a.id])).rejects.toThrow(/categor/i);
    await expect(categories.reorder([a.id, b.id, 77])).rejects.toThrow(/categor/i);
    expect((await categories.list()).map((x) => x.name)).toEqual(['A', 'B']);
  });

  it('setHidden toggles the flag', async () => {
    const { categories } = await setup();
    const a = await categories.create('A');
    await categories.setHidden(a.id, true);
    expect((await categories.list())[0]?.hidden).toBe(true);
    await categories.setHidden(a.id, false);
    expect((await categories.list())[0]?.hidden).toBe(false);
    await expect(categories.setHidden(5, true)).rejects.toThrow(/5/);
  });

  it('removing a category keeps its series in the library', async () => {
    const { db, categories } = await setup();
    await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
    await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?)", ['c'.repeat(64), 'a'.repeat(64)]);
    await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    await db.exec("INSERT INTO manga(id,source_id,remote_key,title,in_library) VALUES (1,1,'k','T',1)");
    const c = await categories.create('Temp');
    await db.exec('INSERT INTO manga_category(manga_id,category_id) VALUES (1,?)', [c.id]);
    await categories.remove(c.id);
    expect(await categories.list()).toEqual([]);
    expect(await db.query('SELECT * FROM manga_category')).toEqual([]);
    expect(await db.query('SELECT in_library FROM manga')).toEqual([{ in_library: 1 }]);
  });

  it('remove of an unknown id is an error', async () => {
    const { categories } = await setup();
    await expect(categories.remove(3)).rejects.toThrow(/3/);
  });
});
