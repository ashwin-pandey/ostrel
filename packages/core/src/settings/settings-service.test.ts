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

  it('settings return the Phase 4 defaults', async () => {
    const { settings, db } = await setup();
    expect(await settings.get('downloadWifiOnly')).toBe(true);
    expect(await settings.get('downloadCapBytes')).toBe(5_368_709_120);
    expect(await settings.get('imageCacheCapBytes')).toBe(524_288_000);
    expect(await settings.get('deleteReadDownloads')).toBe(false);
    expect(await settings.get('updateSkipCompleted')).toBe(true);
    expect(await settings.get('updateExcludedCategoryIds')).toEqual([]);
    expect(await settings.get('lastUpdateRunAt')).toBeNull();
    expect(await db.query('SELECT * FROM app_setting')).toEqual([]);
  });

  it('an invalid stored downloadCapBytes falls back to the default', async () => {
    const { settings, db, log } = await setup();
    for (const bad of ['"5 GB"', '-1', '1.5', '0', 'null', '1e15']) {
      await db.exec("INSERT INTO app_setting(key, value) VALUES ('downloadCapBytes', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [bad]);
      expect(await settings.get('downloadCapBytes'), bad).toBe(SETTING_DEFAULTS.downloadCapBytes);
    }
    expect(log).toHaveBeenCalledTimes(6);
  });

  it('Phase 4 setters validate: caps are positive whole numbers, category ids a list of whole numbers, lastUpdateRunAt a time or null', async () => {
    const { settings } = await setup();
    await expect(settings.set('downloadCapBytes', 0)).rejects.toThrow(SettingValueError);
    await expect(settings.set('imageCacheCapBytes', 1.5)).rejects.toThrow(SettingValueError);
    await expect(settings.set('updateExcludedCategoryIds', [1, 'x'] as never)).rejects.toThrow(SettingValueError);
    await expect(settings.set('updateExcludedCategoryIds', [1, 1.5])).rejects.toThrow(SettingValueError);
    await expect(settings.set('lastUpdateRunAt', -5)).rejects.toThrow(SettingValueError);
    await settings.set('lastUpdateRunAt', null);
    expect(await settings.get('lastUpdateRunAt')).toBeNull();
  });

  it('double-tap zoom is off by default, so single taps stay instant until the reader opts in', async () => {
    const { settings } = await setup();
    expect((await settings.get('readerDefaults')).doubleTapZoom).toBe(false);
    expect(SETTING_DEFAULTS.readerDefaults.doubleTapZoom).toBe(false);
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
      downloadWifiOnly: false,
      downloadCapBytes: 10_737_418_240,
      imageCacheCapBytes: 262_144_000,
      deleteReadDownloads: true,
      updateSkipCompleted: false,
      updateExcludedCategoryIds: [2, 5],
      lastUpdateRunAt: 1_700_000_000_000,
      sourceLanguages: ['en', 'es'],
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

  it('the languages shown on the Sources tab default to all (null), and keep a list of language codes', async () => {
    const { settings } = await setup();
    expect(await settings.get('sourceLanguages')).toBeNull();
    await settings.set('sourceLanguages', ['en', 'pt-BR']);
    expect(await settings.get('sourceLanguages')).toEqual(['en', 'pt-BR']);
    await settings.set('sourceLanguages', null);
    expect(await settings.get('sourceLanguages')).toBeNull();
  });

  it('refuses a language list that is not a list of short codes', async () => {
    const { settings } = await setup();
    await expect(settings.set('sourceLanguages', 'en' as never)).rejects.toThrow(SettingValueError);
    await expect(settings.set('sourceLanguages', [''])).rejects.toThrow(SettingValueError);
    await expect(settings.set('sourceLanguages', [1] as never)).rejects.toThrow(SettingValueError);
    await expect(settings.set('sourceLanguages', ['x'.repeat(40)])).rejects.toThrow(SettingValueError);
  });

  it('the chosen source languages are still there after the app is closed and opened again', async () => {
    const { ports, settings } = await setup();
    await settings.set('sourceLanguages', ['en', 'es']);
    const reopened = createSettingsService(ports); // a new service over the same database, as after a restart
    expect(await reopened.get('sourceLanguages')).toEqual(['en', 'es']);
    await settings.set('sourceLanguages', null);
    expect(await createSettingsService(ports).get('sourceLanguages')).toBeNull();
  });
});
