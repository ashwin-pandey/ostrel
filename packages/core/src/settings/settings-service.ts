import { READING_MODES } from '@ostrel/shared';
import type { NovelReaderDefaults, ReaderDefaults, SettingKey, SettingsMap, SettingsService } from '../core-api';
import type { Ports } from '../ports';

export class SettingValueError extends Error {
  constructor(key: string, reason: string) {
    super(`invalid value for setting "${key}": ${reason}`);
    this.name = 'SettingValueError';
  }
}

export const SETTING_DEFAULTS: SettingsMap = {
  hideNsfw: true,
  incognito: false,
  incognitoSavesProgress: false,
  libraryGridColumns: 3,
  readerDefaults: { mode: 'paged-ltr', showPageNumber: true, keepAwake: true, cropBorders: false, doubleTapZoom: false },
  novelReaderDefaults: { fontSize: 18, lineHeight: 1.6, fontFamily: 'serif', theme: 'light', margin: 16, align: 'left' },
  installStatusVisible: false,
  downloadWifiOnly: true,
  downloadCapBytes: 5_368_709_120,
  imageCacheCapBytes: 524_288_000,
  deleteReadDownloads: false,
  updateSkipCompleted: true,
  updateExcludedCategoryIds: [],
  lastUpdateRunAt: null,
  sourceLanguages: null,
};

// ---- validators: each returns the clean value or throws a string reason ------------------------------------------

type Check<T> = (v: unknown) => T;
const fail = (reason: string): never => {
  throw reason;
};

const bool: Check<boolean> = (v) => (typeof v === 'boolean' ? v : fail('expected true or false'));

const int =
  (min: number, max: number): Check<number> =>
  (v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fail(`expected a whole number from ${min} to ${max}`);

const num =
  (min: number, max: number): Check<number> =>
  (v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fail(`expected a number from ${min} to ${max}`);

const list =
  <T>(item: Check<T>): Check<T[]> =>
  (v) => {
    if (!Array.isArray(v)) return fail('expected a list');
    return v.map((x) => {
      try {
        return item(x);
      } catch (e) {
        return fail(`item: ${String(e)}`);
      }
    });
  };

const nullable =
  <T>(item: Check<T>): Check<T | null> =>
  (v) =>
    v === null ? null : item(v);

const oneOf =
  <T extends string>(options: readonly T[]): Check<T> =>
  (v) =>
    typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fail(`expected one of ${options.join(', ')}`);

/** A plain object with exactly these keys (no extras, none missing), each checked. */
function shape<T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail('expected an object');
    const input = v as Record<string, unknown>;
    const names = Object.keys(fields);
    const extra = Object.keys(input).find((k) => !names.includes(k));
    if (extra !== undefined) return fail(`unknown field "${extra}"`);
    const out: Record<string, unknown> = {};
    for (const name of names) {
      if (!(name in input)) return fail(`missing field "${name}"`);
      try {
        out[name] = (fields as Record<string, Check<unknown>>)[name]?.(input[name]);
      } catch (e) {
        return fail(`${name}: ${String(e)}`);
      }
    }
    return out as T;
  };
}

/** A language code such as `en`, `pt-BR` or `multi`: a short, non-empty word. */
const languageCode: Check<string> = (v) => (typeof v === 'string' && v.length >= 1 && v.length <= 35 ? v : fail('expected a language code'));

const CHECKS: { [K in SettingKey]: Check<SettingsMap[K]> } = {
  hideNsfw: bool,
  incognito: bool,
  incognitoSavesProgress: bool,
  libraryGridColumns: int(1, 6),
  readerDefaults: shape<ReaderDefaults>({ mode: oneOf(READING_MODES), showPageNumber: bool, keepAwake: bool, cropBorders: bool, doubleTapZoom: bool }),
  novelReaderDefaults: shape<NovelReaderDefaults>({
    fontSize: num(8, 48),
    lineHeight: num(1, 3),
    fontFamily: oneOf(['serif', 'sans', 'mono'] as const),
    theme: oneOf(['light', 'sepia', 'dark', 'black'] as const),
    margin: num(0, 64),
    align: oneOf(['left', 'justify'] as const),
  }),
  installStatusVisible: bool,
  downloadWifiOnly: bool,
  downloadCapBytes: int(1, 1e12),
  imageCacheCapBytes: int(1, 1e12),
  deleteReadDownloads: bool,
  updateSkipCompleted: bool,
  updateExcludedCategoryIds: list(int(1, Number.MAX_SAFE_INTEGER)),
  lastUpdateRunAt: nullable(int(0, Number.MAX_SAFE_INTEGER)),
  sourceLanguages: nullable(list(languageCode)),
};

const KEYS = Object.keys(CHECKS) as SettingKey[];
const isKey = (k: string): k is SettingKey => (KEYS as string[]).includes(k);
const clone = <T>(v: T): T => structuredClone(v);

export type SettingsOptions = {
  /** Told when a stored value is invalid and the default is used instead. Defaults to doing nothing. */
  log?: (message: string) => void;
};

/**
 * Typed app settings in the `app_setting` table (value is JSON). Reading an unset or invalid value gives the
 * default and never writes. `set` validates first and only then stores and notifies.
 */
export function createSettingsService(ports: Pick<Ports, 'db'>, options: SettingsOptions = {}): SettingsService {
  const { db } = ports;
  const log = options.log ?? (() => undefined);
  const listeners = new Map<SettingKey, Set<(value: never) => void>>();

  const keyOf = (key: string): SettingKey => {
    if (!isKey(key)) throw new SettingValueError(key, 'unknown setting');
    return key;
  };

  return {
    async get<K extends SettingKey>(key: K): Promise<SettingsMap[K]> {
      const k = keyOf(key) as K;
      const rows = await db.query<{ value: string }>('SELECT value FROM app_setting WHERE key = ?', [k]);
      if (rows.length === 0) return clone(SETTING_DEFAULTS[k]);
      try {
        return CHECKS[k](JSON.parse(rows[0]?.value ?? 'null'));
      } catch (e) {
        log(`setting "${k}" holds an invalid value (${e instanceof SyntaxError ? 'not JSON' : String(e)}); using the default`);
        return clone(SETTING_DEFAULTS[k]);
      }
    },

    async set<K extends SettingKey>(key: K, value: SettingsMap[K]): Promise<void> {
      const k = keyOf(key) as K;
      let clean: SettingsMap[K];
      try {
        clean = CHECKS[k](value);
      } catch (e) {
        throw new SettingValueError(k, String(e));
      }
      await db.exec('INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, JSON.stringify(clean)]);
      for (const fn of [...(listeners.get(k) ?? [])]) {
        try {
          (fn as (v: SettingsMap[K]) => void)(clone(clean));
        } catch {
          // one broken subscriber must not stop the others or fail the write that already happened
        }
      }
    },

    subscribe(key, fn) {
      const k = keyOf(key);
      const set = listeners.get(k) ?? new Set();
      listeners.set(k, set);
      set.add(fn as (value: never) => void);
      return () => {
        set.delete(fn as (value: never) => void);
      };
    },
  };
}
