import type { SettingDef } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { SettingValue } from '../core-api';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { SourceError } from './errors';
import { createSourcePreferences } from './preferences';

const DEFS: SettingDef[] = [
  { type: 'header', label: 'Images' },
  { type: 'toggle', key: 'saver', label: 'Data saver', default: false },
  { type: 'text', key: 'name', label: 'Name', default: 'x' },
  { type: 'text', key: 'token', label: 'Token', secret: true },
  { type: 'select', key: 'quality', label: 'Quality', options: [{ value: 'hi', label: 'High' }, { value: 'lo', label: 'Low' }], default: 'hi' },
  { type: 'multi', key: 'langs', label: 'Languages', options: [{ value: 'en', label: 'EN' }, { value: 'ja', label: 'JA' }], default: ['en'] },
];

async function setup(opts: { noPush?: boolean } = {}) {
  const ports = createFakePorts();
  await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
  const pushed: { key: string; value: unknown }[] = [];
  const invoke = (async (_id: number, method: string, args: unknown[]) => {
    if (method === 'settings') return DEFS;
    if (method === 'setPreference') {
      if (opts.noPush) throw new SourceError('source has no method setPreference', { code: 'NO_METHOD' });
      pushed.push({ key: args[0] as string, value: args[1] });
      return null;
    }
    throw new Error(`unexpected ${method}`);
  }) as never;
  return { ports, pushed, prefs: createSourcePreferences(ports, { invoke }) };
}
const rows = (ports: Awaited<ReturnType<typeof setup>>['ports']) => ports.db.query<{ key: string; value: string }>('SELECT key, value FROM source_storage ORDER BY key');

describe('source preferences (ITT-98 J8.3 core side)', () => {
  it('returns the definitions and the values: stored ones, else the defaults', async () => {
    const { prefs } = await setup();
    const p = await prefs.preferences(1);
    expect(p.defs).toEqual(DEFS);
    expect(p.values).toEqual({ saver: false, name: 'x', quality: 'hi', langs: ['en'] });
  });

  it('setPreference validates, stores under pref:<key>, and tells the extension', async () => {
    const { prefs, pushed, ports } = await setup();
    await prefs.setPreference(1, 'saver', true);
    await prefs.setPreference(1, 'quality', 'lo');
    await prefs.setPreference(1, 'langs', ['en', 'ja']);
    expect((await prefs.preferences(1)).values).toMatchObject({ saver: true, quality: 'lo', langs: ['en', 'ja'] });
    expect(await rows(ports)).toEqual([{ key: 'pref:langs', value: '["en","ja"]' }, { key: 'pref:quality', value: '"lo"' }, { key: 'pref:saver', value: 'true' }]);
    expect(pushed).toEqual([{ key: 'saver', value: true }, { key: 'quality', value: 'lo' }, { key: 'langs', value: ['en', 'ja'] }]);
  });

  it('refuses an unknown key, a layout row, a wrong type, a value outside the options and an oversize text; nothing is stored or pushed', async () => {
    const { prefs, pushed, ports } = await setup();
    const bad: [string, SettingValue][] = [['nope', true], ['saver', 'yes'], ['name', true], ['quality', 'medium'], ['langs', ['fr']], ['langs', 'en'], ['name', 'x'.repeat(501)], ['quality', ['hi']]];
    for (const [k, v] of bad) await expect(prefs.setPreference(1, k, v), `${k}=${String(v)}`).rejects.toThrow();
    await expect(prefs.setPreference(1, '', 'x')).rejects.toThrow();
    expect(await rows(ports)).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('a secret text goes to the secret store, never into the database, and still comes back', async () => {
    const { prefs, ports } = await setup();
    await prefs.setPreference(1, 'token', 'abc123');
    expect(JSON.stringify(await rows(ports))).not.toContain('abc123');
    expect((await prefs.preferences(1)).values['token']).toBe('abc123');
  });

  it('an extension without setPreference still keeps the value (a JavaScript source reads its own)', async () => {
    const { prefs, ports } = await setup({ noPush: true });
    await prefs.setPreference(1, 'saver', true);
    expect(await rows(ports)).toEqual([{ key: 'pref:saver', value: 'true' }]);
  });

  it('a stored value that no longer fits the definition is ignored for the default', async () => {
    const { prefs, ports } = await setup();
    await ports.db.exec("INSERT INTO source_storage(source_id,key,value) VALUES (1,'pref:quality','\"gone\"')");
    expect((await prefs.preferences(1)).values['quality']).toBe('hi');
  });

  it('createCore wires it to the invoker: a jvm source reports its settings and gets the new value', async () => {
    const ports = createFakePorts();
    const jvm = createFakeJvm('running');
    ports.jvm = jvm;
    const core = await createCore(ports, { reloadPackages: false });
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
    jvm.onCall = (c) => (c.method === 'settings' ? DEFS : null);
    expect((await core.sources.preferences(1)).values).toMatchObject({ quality: 'hi' });
    await expect(core.sources.preferences(99)).rejects.toThrow(); // an unknown source fails clearly
    await core.sources.setPreference(1, 'saver', true);
    expect(jvm.calls.at(-1)).toMatchObject({ method: 'setPreference', args: ['saver', true], pkg: 'com.example.ext', sourceKey: '42' });
  });

});

describe('stored preferences are sent again once per JVM launch (ITT-98 L16)', () => {
  async function jvmSetup() {
    const ports = createFakePorts();
    const jvm = createFakeJvm('running');
    jvm.running = { launchId: 'l1' };
    ports.jvm = jvm;
    const core = await createCore(ports, { reloadPackages: false });
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
    jvm.onCall = (c) => (c.method === 'settings' ? DEFS : c.method === 'getPopular' ? { items: [], hasNext: false } : null);
    const methods = () => jvm.calls.map((c) => c.method + (c.method === 'setPreference' ? `:${String(c.args[0])}` : ''));
    return { ports, jvm, core, methods };
  }

  it('the first call of a launch sends every stored value (secret ones too) before the call itself, once', async () => {
    const { core, jvm, methods } = await jvmSetup();
    await core.sources.setPreference(1, 'saver', true);
    await core.sources.setPreference(1, 'token', 'abc123'); // sent live in launch l1
    jvm.running = { launchId: 'l2' }; // the JVM restarted: the extension has lost them
    jvm.calls.length = 0;
    await core.sources.invoke(1, 'getPopular', [1]);
    expect(methods().slice(0, -1).sort()).toEqual(['setPreference:saver', 'setPreference:token']);
    expect(methods().at(-1)).toBe('getPopular');
    expect(jvm.calls.find((c) => c.args[0] === 'token')?.args[1]).toBe('abc123');
    jvm.calls.length = 0;
    await core.sources.invoke(1, 'getPopular', [1]);
    expect(methods()).toEqual(['getPopular']);
  });

  it('a new launch sends them again', async () => {
    const { core, jvm, methods } = await jvmSetup();
    await core.sources.setPreference(1, 'saver', true);
    await core.sources.invoke(1, 'getPopular', [1]);
    jvm.running = { launchId: 'l2' };
    jvm.calls.length = 0;
    await core.sources.invoke(1, 'getPopular', [1]);
    expect(methods()).toEqual(['setPreference:saver', 'getPopular']);
  });

  it('a failing push never fails the call', async () => {
    const { core, jvm } = await jvmSetup();
    await core.sources.setPreference(1, 'saver', true);
    jvm.onCall = (c) => {
      if (c.method === 'setPreference') throw new Error('no such method');
      return { items: [], hasNext: false };
    };
    await expect(core.sources.invoke(1, 'getPopular', [1])).resolves.toEqual({ items: [], hasNext: false });
  });

  it('nothing is sent when nothing is stored, and setting a value does not trigger the bulk push', async () => {
    const { core, jvm, methods } = await jvmSetup();
    await core.sources.invoke(1, 'getPopular', [1]);
    expect(methods()).toEqual(['getPopular']);
    jvm.calls.length = 0;
    await core.sources.setPreference(1, 'saver', true);
    expect(methods()).toEqual(['settings', 'setPreference:saver']);
  });
});
