import { z } from 'zod';
import { ApkRepoEntrySchema, type ApkRepoEntry } from './apk-repo';
import { MAX_INDEX_BYTES, RepoIndexError, gunzipCapped } from './repo-index';

// Parser for the index of an APK extension repository (decision D8, ITT-98 J5.1). Three formats exist: a protobuf
// store (the current one), the same store as JSON, and a legacy `repo.json` plus `index.min.json`. All input is
// untrusted: bounded in size, strict about the wire format, and validated with zod. Pure: no network, no clock.
// Field numbers follow the benchmark's published store model (see docs/RESEARCH_APK_EXTENSIONS.md); no repository is named.

export type ApkIndexErrorCode = 'INVALID' | 'TOO_LARGE' | 'BAD_KEY';

const USER_MESSAGES: Record<ApkIndexErrorCode, string> = {
  INVALID: 'This address is not a repository index. Try the address that ends in index.min.json.',
  TOO_LARGE: 'This repository index is too large to read.',
  BAD_KEY: 'This repository does not carry a valid signing key, so it cannot be added.',
};

export class ApkIndexError extends Error {
  readonly code: ApkIndexErrorCode;
  /** A short sentence for the person using the app; `message` keeps the technical text for the log. */
  readonly userMessage: string;
  constructor(code: ApkIndexErrorCode, message: string) {
    super(message);
    this.name = 'ApkIndexError';
    this.code = code;
    this.userMessage = USER_MESSAGES[code];
  }
}

export type ApkStore = {
  name: string;
  badgeLabel: string;
  /** SHA-256 of the signer certificate every APK in this store must carry, lowercase hex. Pinned when the store is added. */
  signingKey: string;
  website: string;
  discord: string | null;
  /** Address of a separate extension list, when the index does not hold it. */
  extensionListUrl: string | null;
  /** Legacy `repo.json` may point at a newer index. */
  indexV2: string | null;
  legacy: boolean;
  /** Null when the list is elsewhere (`extensionListUrl`, or the legacy index). */
  extensions: ApkRepoEntry[] | null;
  /** Entries dropped because they failed validation. */
  skipped: number;
};

const MAX_EXTENSIONS = 5000;

// ---- protobuf reading ------------------------------------------------------------------------------------------

type Field = { n: number; v: bigint } | { n: number; b: Uint8Array };
const bad = (msg: string): never => {
  throw new ApkIndexError('INVALID', msg);
};

function readVarint(buf: Uint8Array, at: { i: number }): bigint {
  let result = 0n;
  for (let shift = 0n, count = 0; ; shift += 7n, count++) {
    if (count >= 10 || at.i >= buf.length) return bad('bad varint in the index');
    const byte = buf[at.i++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
  }
}

function readFields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  const at = { i: 0 };
  while (at.i < buf.length) {
    const key = readVarint(buf, at);
    const n = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (n < 1 || n > 536_870_911) bad('bad field number in the index');
    if (wire === 0) out.push({ n, v: readVarint(buf, at) });
    else if (wire === 2) {
      const len = readVarint(buf, at);
      if (len > BigInt(buf.length - at.i)) bad('a field runs past the end of the index');
      out.push({ n, b: buf.subarray(at.i, at.i + Number(len)) });
      at.i += Number(len);
    } else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      if (at.i + size > buf.length) bad('a field runs past the end of the index');
      at.i += size; // not used by the store model
    } else bad('unsupported wire type in the index');
  }
  return out;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const text = (f: Field | undefined): string | undefined => {
  if (!f) return undefined;
  if (!('b' in f)) return bad('expected text in the index');
  try {
    return decoder.decode(f.b);
  } catch {
    return bad('text in the index is not valid UTF-8');
  }
};
const bytesOf = (f: Field | undefined): Uint8Array | undefined => (f && 'b' in f ? f.b : f ? bad('expected a message in the index') : undefined);
const last = (fields: Field[], n: number): Field | undefined => {
  for (let i = fields.length - 1; i >= 0; i--) if (fields[i]!.n === n) return fields[i];
  return undefined;
};
const all = (fields: Field[], n: number) => fields.filter((f) => f.n === n);
const int = (f: Field | undefined): bigint | undefined => (f && 'v' in f ? f.v : f ? bad('expected a number in the index') : undefined);

type RawSource = { id?: string; name?: string; language?: string; homeUrl?: string };
type RawExtension = { name?: string; packageName?: string; apkUrl?: string; iconUrl?: string; extensionLib?: string; versionCode?: number; versionName?: string; warning?: unknown; sources: RawSource[] };

function protoSource(buf: Uint8Array): RawSource {
  const f = readFields(buf);
  const id = int(last(f, 1));
  return { id: id === undefined ? '0' : BigInt.asIntN(64, id).toString(), name: text(last(f, 2)) ?? '', language: text(last(f, 3)) ?? '', homeUrl: text(last(f, 4)) ?? '' };
}

function protoExtension(buf: Uint8Array): RawExtension {
  const f = readFields(buf);
  const res = bytesOf(last(f, 3));
  const resources = res ? readFields(res) : [];
  const code = int(last(f, 5));
  if (code !== undefined && code > BigInt(Number.MAX_SAFE_INTEGER)) bad('versionCode is too large');
  return {
    name: text(last(f, 1)),
    packageName: text(last(f, 2)),
    apkUrl: text(last(resources, 1)),
    iconUrl: text(last(resources, 2)) || undefined,
    extensionLib: text(last(f, 4)),
    versionCode: code === undefined ? undefined : Number(code),
    versionName: text(last(f, 6)),
    warning: int(last(f, 7)) ?? 0n,
    sources: all(f, 8).map((s) => protoSource(bytesOf(s)!)),
  };
}

function protoExtensionList(buf: Uint8Array): RawExtension[] {
  const list = readFields(buf);
  if (list.filter((f) => f.n === 1).length > MAX_EXTENSIONS) bad('too many extensions in the index');
  return all(list, 1).map((e) => protoExtension(bytesOf(e)!));
}

// ---- normalising -----------------------------------------------------------------------------------------------

const WARNING_NAMES: Record<string, ApkRepoEntry['contentWarning']> = { SAFE: 'safe', MIXED: 'mixed', NSFW: 'nsfw', UNSPECIFIED: 'mixed' };
function warningOf(w: unknown): ApkRepoEntry['contentWarning'] {
  if (typeof w === 'bigint' || typeof w === 'number') return ({ 1: 'safe', 2: 'mixed', 3: 'nsfw' } as const)[Number(w) as 1 | 2 | 3] ?? 'mixed';
  if (typeof w === 'string') return WARNING_NAMES[w.replace(/^CONTENT_WARNING_/, '').toUpperCase()] ?? 'mixed';
  return 'mixed'; // unknown is never treated as safe
}

/** "1.5" is 15, "1.4.123" is 14: the extension library version. */
function libVersionOf(lib: string | undefined): number {
  const m = /^(\d{1,3})\.(\d{1,3})/.exec(lib ?? '');
  return m ? Number(m[1]) * 10 + Number(m[2]) : 0;
}

function signingKeyOf(raw: string | undefined): string {
  const key = (raw ?? '').replace(/:/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new ApkIndexError('BAD_KEY', 'the store signing key is not a SHA-256 fingerprint');
  return key;
}

function toEntries(raw: RawExtension[], signerSha256: string): { extensions: ApkRepoEntry[]; skipped: number } {
  const extensions: ApkRepoEntry[] = [];
  let skipped = 0;
  for (const e of raw) {
    const langs = new Set(e.sources.map((s) => s.language ?? ''));
    const parsed = ApkRepoEntrySchema.safeParse({
      pkg: e.packageName,
      name: (e.name ?? '').replace(/^Tachiyomi: /, ''),
      versionCode: e.versionCode,
      versionName: e.versionName,
      libVersion: libVersionOf(e.extensionLib),
      signerSha256,
      apkUrl: e.apkUrl,
      ...(e.iconUrl ? { iconUrl: e.iconUrl } : {}),
      lang: langs.size === 1 ? [...langs][0] : 'all',
      contentWarning: warningOf(e.warning),
      sources: e.sources.map((s) => ({ key: s.id, name: s.name, lang: s.language, ...(s.homeUrl ? { homeUrl: s.homeUrl } : {}) })),
    });
    if (parsed.success) extensions.push(parsed.data);
    else skipped++;
  }
  return { extensions, skipped };
}

const StoreMetaSchema = z.object({ name: z.string().min(1).max(200), badgeLabel: z.string().max(40), website: z.string().max(2048), discord: z.string().max(2048).nullable() });

function unpack(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_INDEX_BYTES) throw new ApkIndexError('TOO_LARGE', 'the index is too large');
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      return gunzipCapped(bytes, MAX_INDEX_BYTES);
    } catch (e) {
      if (e instanceof RepoIndexError) throw new ApkIndexError(e.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'INVALID', e.message);
      throw e;
    }
  }
  return bytes;
}

function parseJson(raw: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return bad('the index is not valid JSON');
  }
}

type JsonObject = Record<string, unknown>;
const obj = (v: unknown): JsonObject => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as JsonObject) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function jsonExtension(v: unknown): RawExtension {
  const e = obj(v);
  const res = obj(e.resources);
  return {
    name: str(e.name), packageName: str(e.packageName), apkUrl: str(res.apkUrl), iconUrl: str(res.iconUrl) || undefined, extensionLib: str(e.extensionLib),
    versionCode: typeof e.versionCode === 'number' ? e.versionCode : undefined, versionName: str(e.versionName), warning: e.contentWarning ?? 0,
    sources: (Array.isArray(e.sources) ? e.sources : []).map((s) => {
      const o = obj(s);
      return { id: typeof o.id === 'number' || typeof o.id === 'string' ? String(o.id) : undefined, name: str(o.name) ?? '', language: str(o.language) ?? '', homeUrl: str(o.homeUrl) ?? '' };
    }),
  };
}

function jsonExtensions(v: unknown): RawExtension[] {
  const list = obj(v).extensions;
  if (!Array.isArray(list)) return bad('the index has no extension list');
  if (list.length > MAX_EXTENSIONS) bad('too many extensions in the index');
  return list.map(jsonExtension);
}

// ---- public API ------------------------------------------------------------------------------------------------

/** Parses a store index: protobuf or JSON (gzip allowed), or a legacy `repo.json`. */
export function parseApkStore(bytes: Uint8Array): ApkStore {
  const raw = unpack(bytes);
  if (raw[0] === 0x7b) {
    const j = obj(parseJson(raw));
    if (j.meta !== undefined) {
      const m = obj(j.meta);
      const name = str(m.name);
      const meta = StoreMetaSchema.safeParse({ name, badgeLabel: str(m.shortName) ?? name, website: str(m.website) ?? '', discord: null });
      if (!meta.success) return bad('the legacy repository description is invalid');
      return { ...meta.data, signingKey: signingKeyOf(str(m.signingKeyFingerprint)), extensionListUrl: null, indexV2: str(j.index_v2) ?? null, legacy: true, extensions: null, skipped: 0 };
    }
    const c = obj(j.contact);
    const meta = StoreMetaSchema.safeParse({ name: str(j.name), badgeLabel: str(j.badgeLabel) ?? str(j.name), website: str(c.website) ?? '', discord: str(c.discord) ?? null });
    if (!meta.success) return bad('the store description is invalid');
    const signingKey = signingKeyOf(str(j.signingKey));
    const inline = j.extensionList === undefined || j.extensionList === null ? null : toEntries(jsonExtensions(j.extensionList), signingKey);
    return { ...meta.data, signingKey, extensionListUrl: str(j.extensionListUrl) ?? null, indexV2: null, legacy: false, extensions: inline?.extensions ?? null, skipped: inline?.skipped ?? 0 };
  }
  const f = readFields(raw);
  const contact = bytesOf(last(f, 4));
  const cf = contact ? readFields(contact) : [];
  const meta = StoreMetaSchema.safeParse({ name: text(last(f, 1)), badgeLabel: text(last(f, 2)) ?? text(last(f, 1)), website: text(last(cf, 1)) ?? '', discord: text(last(cf, 2)) ?? null });
  if (!meta.success) return bad('the store description is invalid');
  const signingKey = signingKeyOf(text(last(f, 3)));
  const list = bytesOf(last(f, 101));
  const inline = list ? toEntries(protoExtensionList(list), signingKey) : null;
  return { ...meta.data, signingKey, extensionListUrl: text(last(f, 102)) ?? null, indexV2: null, legacy: false, extensions: inline?.extensions ?? null, skipped: inline?.skipped ?? 0 };
}

/** Parses an extension list served apart from its store (protobuf or JSON), for the store whose key signs it. */
export function parseApkExtensionList(bytes: Uint8Array, store: { signingKey: string }): { extensions: ApkRepoEntry[]; skipped: number } {
  const raw = unpack(bytes);
  return toEntries(raw[0] === 0x7b ? jsonExtensions(parseJson(raw)) : protoExtensionList(raw), signingKeyOf(store.signingKey));
}

/** Parses a legacy `index.min.json`. `baseUrl` is the repository directory (no trailing slash): APKs live in `<base>/apk/`. */
export function parseLegacyApkList(bytes: Uint8Array, store: { signingKey: string }, baseUrl: string): { extensions: ApkRepoEntry[]; skipped: number } {
  const list = parseJson(unpack(bytes));
  if (!Array.isArray(list)) return bad('the legacy index is not a list');
  if (list.length > MAX_EXTENSIONS) bad('too many extensions in the index');
  const base = baseUrl.replace(/\/+$/, '');
  const raw: RawExtension[] = list.map((v) => {
    const e = obj(v);
    const version = str(e.version) ?? '';
    const name = str(e.name) ?? '';
    const lang = str(e.lang) ?? '';
    const apk = str(e.apk) ?? '';
    const sources = (Array.isArray(e.sources) ? e.sources : []).map((s) => {
      const o = obj(s);
      return { id: typeof o.id === 'number' || typeof o.id === 'string' ? String(o.id) : undefined, name: str(o.name) ?? '', language: str(o.lang) ?? '', homeUrl: str(o.baseUrl) ?? '' };
    });
    return {
      name,
      packageName: str(e.pkg),
      // The file name must be plain: it is joined to the repository directory, so it may not walk out of it.
      apkUrl: /^[A-Za-z0-9][A-Za-z0-9._+-]*\.apk$/.test(apk) && !apk.includes('..') ? `${base}/apk/${apk}` : undefined,
      iconUrl: undefined,
      extensionLib: version.slice(0, Math.max(0, version.lastIndexOf('.'))),
      versionCode: typeof e.code === 'number' ? e.code : undefined,
      versionName: version,
      warning: e.nsfw === 1 ? 'MIXED' : 'SAFE',
      sources: sources.length > 0 ? sources : [{ id: '0', name: name.replace(/^Tachiyomi: /, ''), language: lang, homeUrl: '' }],
    };
  });
  return toEntries(raw, signingKeyOf(store.signingKey));
}
