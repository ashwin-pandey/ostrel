import { describe, expect, it, vi } from 'vitest';
import type { ReaderDefaults, SettingsMap } from '../core-api';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createSettingsService, SETTING_DEFAULTS, SettingValueError } from './settings-service';

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  const log = vi.fn();
  return { ports, db: ports.db, log, settings: createSettingsService(ports, { log }) };
}

const reader: ReaderDefaults = { mode: 'webtoon', showPageNumber: false, keepAwake: true, cropBorders: true, doubleTapZoom: false };

describe('SettingsService', () => {
  it('defaults are returned when nothing is stored', async () => {
    const { settings, db } = await setup();
    expect(await settings.get('hideNsfw')).toBe(true);
    expect(await settings.get('incognito')).toBe(false);
    expect(await settings.get('incognitoSavesProgress')).toBe(false);
    expect(await settings.get('installStatusVisible')).toBe(false);
    expect(await settings.get('libraryGridColumns')).toBe(SETTING_DEFAULTS.libraryGridColumns);
    expect(await settings.get('readerDefaults')).toEqual(SETTING_DEFAULTS.readerDefaults);
    expect(await settings.get('novelReaderDefaults')).toEqual(SETTING_DEFAULTS.novelReaderDefaults);
    expect(await db.query('SELECT * FROM app_setting')).toEqual([]); // reading never writes
  });

  it('a returned default is a copy: changing it does not change later reads', async () => {
    const { settings } = await setup();
    const r = await settings.get('readerDefaults');
    r.mode = 'vertical';
    expect((await settings.get('readerDefaults')).mode).toBe(SETTING_DEFAULTS.readerDefaults.mode);
  });

  it('set then get round-trips every key', async () => {
    const { settings } = await setup();
    const values: SettingsMap = {
      hideNsfw: false,
      incognito: true,
      incognitoSavesProgress: true,
      libraryGridColumns: 4,
      readerDefaults: reader,
      novelReaderDefaults: { fontSize: 20, lineHeight: 1.8, fontFamily: 'mono', theme: 'sepia', margin: 24, align: 'justify' },
      installStatusVisible: true,
    };
    for (const k of Object.keys(values) as (keyof SettingsMap)[]) {
      await settings.set(k, values[k] as never);
      expect(await settings.get(k)).toEqual(values[k]);
    }
  });

  it('set overwrites the stored value in one row per key', async () => {
    const { settings, db } = await setup();
    await settings.set('hideNsfw', false);
    await settings.set('hideNsfw', true);
    expect(await db.query('SELECT key, value FROM app_setting')).toEqual([{ key: 'hideNsfw', value: 'true' }]);
  });

  it('an invalid stored value falls back to the default and is logged', async () => {
    const { settings, db, log } = await setup();
    await db.exec("INSERT INTO app_setting(key, value) VALUES ('hideNsfw', '\"yes\"'), ('readerDefaults', '{not json'), ('libraryGridColumns', '99')");
    expect(await settings.get('hideNsfw')).toBe(true);
    expect(await settings.get('readerDefaults')).toEqual(SETTING_DEFAULTS.readerDefaults);
    expect(await settings.get('libraryGridColumns')).toBe(SETTING_DEFAULTS.libraryGridColumns);
    expect(log).toHaveBeenCalledTimes(3);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('hideNsfw'), expect.stringContaining('readerDefaults'), expect.stringContaining('libraryGridColumns')]);
  });

  it('a stored object with an unknown reading mode or extra keys is invalid', async () => {
    const { settings, db } = await setup();
    await db.exec('INSERT INTO app_setting(key, value) VALUES (?, ?)', ['readerDefaults', JSON.stringify({ ...reader, mode: 'scroll' })]);
    expect(await settings.get('readerDefaults')).toEqual(SETTING_DEFAULTS.readerDefaults);
    await db.exec('UPDATE app_setting SET value = ?', [JSON.stringify({ ...reader, extra: 1 })]);
    expect(await settings.get('readerDefaults')).toEqual(SETTING_DEFAULTS.readerDefaults);
  });

  it('set rejects an invalid value and stores nothing', async () => {
    const { settings, db } = await setup();
    await expect(settings.set('libraryGridColumns', 0)).rejects.toThrow(SettingValueError);
    await expect(settings.set('libraryGridColumns', 2.5)).rejects.toThrow(SettingValueError);
    await expect(settings.set('hideNsfw', 'no' as never)).rejects.toThrow(SettingValueError);
    await expect(settings.set('readerDefaults', { ...reader, mode: 'x' } as never)).rejects.toThrow(SettingValueError);
    expect(await db.query('SELECT * FROM app_setting')).toEqual([]);
  });

  it('set rejects an unknown key', async () => {
    const { settings } = await setup();
    await expect(settings.set('nope' as never, true as never)).rejects.toThrow(SettingValueError);
    await expect(settings.get('nope' as never)).rejects.toThrow(SettingValueError);
  });

  it('set notifies subscribers of that key with the new value', async () => {
    const { settings } = await setup();
    const hide = vi.fn();
    const other = vi.fn();
    settings.subscribe('hideNsfw', hide);
    settings.subscribe('incognito', other);
    await settings.set('hideNsfw', false);
    expect(hide).toHaveBeenCalledExactlyOnceWith(false);
    expect(other).not.toHaveBeenCalled();
  });

  it('unsubscribe stops notifications, and a throwing subscriber does not break set or the others', async () => {
    const { settings } = await setup();
    const a = vi.fn();
    const b = vi.fn();
    const off = settings.subscribe('incognito', a);
    settings.subscribe('incognito', () => {
      throw new Error('boom');
    });
    settings.subscribe('incognito', b);
    await settings.set('incognito', true);
    off();
    await settings.set('incognito', false);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('a failed write does not notify', async () => {
    const { settings } = await setup();
    const fn = vi.fn();
    settings.subscribe('libraryGridColumns', fn);
    await expect(settings.set('libraryGridColumns', -1)).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
  });
});
