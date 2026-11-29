import { SettingDefSchema, type SettingDef } from '@ostrel/shared';
import type { SettingValue, SourcePreferences, SourceService } from '../core-api';
import type { Ports } from '../ports';
import { SourceError, SourceResultError } from './errors';

const PREFIX = 'pref:';
const SECRET_MARK = 'pref-secret:';
const MAX_LIST = 200;

const secretKey = (sourceId: number, key: string) => `source-pref:${sourceId}:${key}`;
type Valued = Exclude<SettingDef, { type: 'header' }>;
const isValued = (d: SettingDef): d is Valued => d.type !== 'header';

/** Is `value` a valid value for the definition? The definition comes from the source, but is validated like any source output. */
function fits(def: Valued, value: unknown): value is SettingValue {
  switch (def.type) {
    case 'toggle':
      return typeof value === 'boolean';
    case 'text':
      return typeof value === 'string' && value.length <= 500;
    case 'select':
      return typeof value === 'string' && def.options.some((o) => o.value === value);
    case 'multi':
      return Array.isArray(value) && value.length <= MAX_LIST && value.every((v) => typeof v === 'string' && def.options.some((o) => o.value === v)) && new Set(value).size === value.length;
  }
}

/**
 * The settings a source offers (for an Android extension: its preference screen) and their values. Values live in
 * `source_storage` under `pref:<key>`, secret texts in the SecretPort; the extension is told on every change through the
 * `setPreference` call (a source that has no such method, like a JavaScript one, keeps reading the stored value itself).
 */
export function createSourcePreferences(ports: Ports, deps: { invoke: SourceService['invoke'] }): Pick<SourceService, 'preferences' | 'setPreference'> {
  const { db, secrets } = ports;

  async function defsOf(sourceId: number): Promise<Valued[]> {
    const raw = await deps.invoke<unknown>(sourceId, 'settings', []);
    if (!Array.isArray(raw)) throw new SourceResultError('settings is not a list');
    const defs: Valued[] = [];
    for (const item of raw) {
      const parsed = SettingDefSchema.safeParse(item);
      if (parsed.success && isValued(parsed.data)) defs.push(parsed.data);
    }
    return defs;
  }

  async function stored(sourceId: number, def: Valued): Promise<SettingValue | undefined> {
    if (def.type === 'text' && def.secret) return (await secrets.get(secretKey(sourceId, def.key))) ?? undefined;
    const row = (await db.query<{ value: string }>('SELECT value FROM source_storage WHERE source_id = ? AND key = ?', [sourceId, PREFIX + def.key]))[0];
    if (!row) return undefined;
    try {
      const v: unknown = JSON.parse(row.value);
      return fits(def, v) ? v : undefined; // a value that no longer fits the definition falls back to the default
    } catch {
      return undefined;
    }
  }

  return {
    async preferences(sourceId): Promise<SourcePreferences> {
      const all = await deps.invoke<unknown>(sourceId, 'settings', []);
      const defs = (Array.isArray(all) ? all : []).flatMap((i) => {
        const p = SettingDefSchema.safeParse(i);
        return p.success ? [p.data] : [];
      });
      const values: Record<string, SettingValue> = {};
      for (const def of defs) {
        if (!isValued(def)) continue;
        const v = (await stored(sourceId, def)) ?? def.default;
        if (v !== undefined) values[def.key] = v;
      }
      return { defs, values };
    },

    async setPreference(sourceId, key, value) {
      const def = (await defsOf(sourceId)).find((d) => d.key === key);
      if (!def) throw new Error(`the source has no setting named "${key}"`);
      if (!fits(def, value)) throw new Error(`"${String(value).slice(0, 40)}" is not a valid value for "${key}"`);
      if (def.type === 'text' && def.secret) {
        await secrets.set(secretKey(sourceId, key), value as string);
        // The secret store cannot list its keys, so a marker remembers which secret preferences exist (for the push after a restart).
        await db.exec("INSERT INTO source_storage(source_id, key, value) VALUES (?,?, 'secret') ON CONFLICT(source_id, key) DO NOTHING", [sourceId, SECRET_MARK + key]);
      } else {
        await db.exec('INSERT INTO source_storage(source_id, key, value) VALUES (?,?,?) ON CONFLICT(source_id, key) DO UPDATE SET value = excluded.value', [sourceId, PREFIX + key, JSON.stringify(value)]);
      }
      try {
        await deps.invoke(sourceId, 'setPreference', [key, value]);
      } catch (e) {
        if (!(e instanceof SourceError && e.code === 'NO_METHOD')) throw e; // the value is kept either way
      }
    },
  };
}

/** Every stored preference of a source as `[key, value]`, secret texts included: what the extension is sent after a JVM launch. */
export function createStoredPreferences(ports: Ports): (sourceId: number) => Promise<[string, SettingValue][]> {
  return async (sourceId) => {
    const rows = await ports.db.query<{ key: string; value: string }>("SELECT key, value FROM source_storage WHERE source_id = ? AND (key LIKE 'pref:%' OR key LIKE 'pref-secret:%') ORDER BY key", [sourceId]);
    const out: [string, SettingValue][] = [];
    for (const r of rows) {
      if (r.key.startsWith(SECRET_MARK)) {
        const key = r.key.slice(SECRET_MARK.length);
        const v = await ports.secrets.get(secretKey(sourceId, key));
        if (v !== null) out.push([key, v]);
      } else if (r.key.startsWith(PREFIX)) {
        try {
          out.push([r.key.slice(PREFIX.length), JSON.parse(r.value) as SettingValue]);
        } catch {
          /* an unreadable value is skipped */
        }
      }
    }
    return out;
  };
}
