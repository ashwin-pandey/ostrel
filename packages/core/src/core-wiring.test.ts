import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { NotImplementedError } from './core-api';
import { createFakePorts } from './testing/fakes';

describe('createCore wires the implemented services', () => {
  it('library lists nothing on a fresh database', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.library.list({ filters: {}, sort: 'alpha', direction: 'asc' })).toEqual([]);
  });

  it('categories can be created and listed', async () => {
    const core = await createCore(createFakePorts());
    const created = await core.categories.create('Reading');
    expect(created.name).toBe('Reading');
    expect((await core.categories.list()).map((c) => c.name)).toEqual(['Reading']);
  });

  it('settings return their defaults, accept a change and notify subscribers', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.settings.get('hideNsfw')).toBe(true);
    const seen: boolean[] = [];
    core.settings.subscribe('hideNsfw', (v) => seen.push(v));
    await core.settings.set('hideNsfw', false);
    expect(await core.settings.get('hideNsfw')).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('browse is built: an unknown source is an error from the invoker, not NotImplementedError', async () => {
    const core = await createCore(createFakePorts());
    await expect(core.browse.popular(1, 1)).rejects.not.toBeInstanceOf(NotImplementedError);
  });

  it('backup is built: it exports a file instead of throwing NotImplementedError', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.backup.export()).toBeInstanceOf(Uint8Array);
    expect(await core.images.usage()).toEqual({ bytes: 0, count: 0 }); // built in T3.4
  });

  it('updates is built: status and feed work instead of throwing NotImplementedError', async () => {
    const core = await createCore(createFakePorts());
    expect(core.updates.status()).toEqual({ running: false, total: 0, done: 0, failed: 0 });
    expect(await core.updates.feed({ limit: 5 })).toEqual([]);
    expect(await core.updates.run({ trigger: 'manual' })).toMatchObject({ checked: 0, stoppedBy: 'done' });
  });
});
