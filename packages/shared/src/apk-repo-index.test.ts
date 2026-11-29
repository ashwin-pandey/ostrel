import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { ApkIndexError, parseApkExtensionList, parseApkStore, parseLegacyApkList } from './apk-repo-index';

// ---- a tiny protobuf encoder for the fixtures ----
const enc = new TextEncoder();
const varint = (n: bigint): number[] => {
  let v = BigInt.asUintN(64, n);
  const out: number[] = [];
  while (v > 0x7fn) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
};
const tag = (field: number, wire: number) => varint(BigInt((field << 3) | wire));
const str = (field: number, s: string) => [...tag(field, 2), ...varint(BigInt(enc.encode(s).length)), ...enc.encode(s)];
const msg = (field: number, body: number[]) => [...tag(field, 2), ...varint(BigInt(body.length)), ...body];
const num = (field: number, n: bigint | number) => [...tag(field, 0), ...varint(BigInt(n))];

const SIGNER = 'ab'.repeat(32);
const source = (id: bigint, name: string, lang: string, home = 'http://s.example.invalid/') => msg(8, [...num(1, id), ...str(2, name), ...str(3, lang), ...str(4, home)]);
const extension = (over: { pkg?: string; sources?: number[]; warning?: number } = {}) =>
  msg(1, [
    ...str(1, 'Tachiyomi: Example'),
    ...str(2, over.pkg ?? 'com.example.ext'),
    ...msg(3, [...str(1, 'https://r.example.invalid/apk/example-v1.5.12.apk'), ...str(2, 'https://r.example.invalid/icon/example.png')]),
    ...str(4, '1.5'),
    ...num(5, 12),
    ...str(6, '1.5.12'),
    ...num(7, over.warning ?? 1),
    ...(over.sources ?? source(42n, 'Example', 'en')),
  ]);
const store = (parts: number[]) => new Uint8Array([...str(1, 'Example Store'), ...str(2, 'EX'), ...str(3, SIGNER), ...msg(4, str(1, 'https://r.example.invalid/')), ...parts]);

describe('parseApkStore: protobuf (ITT-98 J5.1)', () => {
  it('reads the store, its contact and the extension list', () => {
    const parsed = parseApkStore(store(msg(101, extension())));
    expect(parsed).toMatchObject({ name: 'Example Store', badgeLabel: 'EX', signingKey: SIGNER, website: 'https://r.example.invalid/', legacy: false, extensionListUrl: null });
    expect(parsed.extensions).toEqual([
      {
        pkg: 'com.example.ext',
        name: 'Example',
        versionCode: 12,
        versionName: '1.5.12',
        libVersion: 15,
        signerSha256: SIGNER,
        apkUrl: 'https://r.example.invalid/apk/example-v1.5.12.apk',
        iconUrl: 'https://r.example.invalid/icon/example.png',
        lang: 'en',
        contentWarning: 'safe',
        sources: [{ key: '42', name: 'Example', lang: 'en', homeUrl: 'http://s.example.invalid/' }],
      },
    ]);
  });

  it('works through gzip and keeps a source id above 2^53 and a negative one exact', () => {
    const big = 9_007_199_254_740_993n;
    const bytes = gzipSync(store(msg(101, extension({ sources: [...source(big, 'A', 'en'), ...source(-5n, 'B', 'ja')] }))));
    const e = parseApkStore(bytes).extensions![0]!;
    expect(e.sources.map((s) => s.key)).toEqual(['9007199254740993', '-5']);
    expect(e.lang).toBe('all'); // more than one language, like the benchmark
  });

  it('maps content warnings, unspecified counts as mixed (unknown is not safe)', () => {
    const w = (n: number) => parseApkStore(store(msg(101, extension({ warning: n })))).extensions![0]!.contentWarning;
    expect([w(1), w(2), w(3), w(0)]).toEqual(['safe', 'mixed', 'nsfw', 'mixed']);
  });

  it('a store that lists its extensions at another address has no list inline', () => {
    const p = parseApkStore(store(str(102, 'https://r.example.invalid/list.pb')));
    expect(p.extensions).toBeNull();
    expect(p.extensionListUrl).toBe('https://r.example.invalid/list.pb');
  });

  it('skips and counts an extension that fails validation, keeps the rest', () => {
    const p = parseApkStore(store(msg(101, [...extension(), ...extension({ pkg: '../bad' })])));
    expect(p.extensions).toHaveLength(1);
    expect(p.skipped).toBe(1);
  });

  it('rejects truncated, hostile and oversized input with a stable code', () => {
    const good = store(msg(101, extension()));
    const code = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof ApkIndexError ? e.code : 'OTHER';
      }
      return 'NONE';
    };
    expect(code(() => parseApkStore(good.slice(0, good.length - 7)))).toBe('INVALID');
    expect(code(() => parseApkStore(new Uint8Array([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f])))).toBe('INVALID'); // length past the end
    expect(code(() => parseApkStore(new Uint8Array(Array(11).fill(0x80))))).toBe('INVALID'); // overlong varint
    expect(code(() => parseApkStore(new Uint8Array([0x0b])))).toBe('INVALID'); // wire type 3 (group)
    expect(code(() => parseApkStore(new Uint8Array(6 * 1024 * 1024).fill(0x0a)))).toBe('TOO_LARGE');
    expect(code(() => parseApkStore(store([])))).toBe('NONE');
    expect(code(() => parseApkStore(new Uint8Array([...str(1, 'N'), ...str(3, 'not-a-key')])))).toBe('BAD_KEY');
    const bomb = gzipSync(new Uint8Array(40 * 1024 * 1024));
    expect(code(() => parseApkStore(bomb))).toBe('TOO_LARGE');
  });

  it('accepts a signing key with colons and capitals and stores it as lowercase hex', () => {
    const colon = SIGNER.toUpperCase().match(/../g)!.join(':');
    const bytes = new Uint8Array([...str(1, 'N'), ...str(2, 'N'), ...str(3, colon), ...msg(4, str(1, 'https://r.example.invalid/'))]);
    expect(parseApkStore(bytes).signingKey).toBe(SIGNER);
  });
});

describe('parseApkStore: JSON', () => {
  const jsonStore = {
    name: 'Example Store', badgeLabel: 'EX', signingKey: SIGNER, contact: { website: 'https://r.example.invalid/' },
    extensionList: { extensions: [{ name: 'Example', packageName: 'com.example.ext', resources: { apkUrl: 'https://r.example.invalid/a.apk', iconUrl: 'https://r.example.invalid/i.png' }, extensionLib: '1.4', versionCode: 3, versionName: '1.4.3', contentWarning: 'CONTENT_WARNING_NSFW', sources: [{ id: 7, name: 'S', language: 'en' }] }] },
  };
  it('reads the same shape, with either spelling of the content warning', () => {
    const e = parseApkStore(enc.encode(JSON.stringify(jsonStore))).extensions![0]!;
    expect(e).toMatchObject({ libVersion: 14, contentWarning: 'nsfw', sources: [{ key: '7', lang: 'en' }] });
    const alt = structuredClone(jsonStore);
    alt.extensionList.extensions[0]!.contentWarning = 'MIXED';
    expect(parseApkStore(enc.encode(JSON.stringify(alt))).extensions![0]!.contentWarning).toBe('mixed');
  });
  it('a legacy repo.json gives the store identity, the list comes from the legacy index', () => {
    const legacy = { meta: { name: 'Old Store', shortName: 'OS', website: 'https://old.example.invalid/', signingKeyFingerprint: SIGNER.toUpperCase() } };
    const p = parseApkStore(enc.encode(JSON.stringify(legacy)));
    expect(p).toMatchObject({ legacy: true, name: 'Old Store', badgeLabel: 'OS', signingKey: SIGNER, extensions: null });
    const list = parseLegacyApkList(enc.encode(JSON.stringify([{ name: 'Tachiyomi: Old', pkg: 'com.example.old', apk: 'old-v1.4.9.apk', lang: 'en', code: 9, version: '1.4.9', nsfw: 1, sources: [{ id: 5, lang: 'en', name: 'Old', baseUrl: 'http://o.example.invalid' }] }, { name: 'Tachiyomi: NoSources', pkg: 'com.example.none', apk: 'n.apk', lang: 'fr', code: 1, version: '1.4.1', nsfw: 0 }])), p, 'https://old.example.invalid/repo');
    expect(list.extensions[0]).toMatchObject({ pkg: 'com.example.old', name: 'Old', apkUrl: 'https://old.example.invalid/repo/apk/old-v1.4.9.apk', libVersion: 14, versionCode: 9, contentWarning: 'mixed', signerSha256: SIGNER });
    expect(list.extensions[1]?.sources).toEqual([{ key: '0', name: 'NoSources', lang: 'fr' }]);
  });
  it('a separate extension list is parsed against the store it belongs to', () => {
    const bytes = enc.encode(JSON.stringify({ extensions: jsonStore.extensionList.extensions }));
    expect(parseApkExtensionList(bytes, { signingKey: SIGNER }).extensions).toHaveLength(1);
  });
  it('rejects an apk address that is not https or points at a private-looking scheme', () => {
    const bad = structuredClone(jsonStore);
    bad.extensionList.extensions[0]!.resources.apkUrl = 'http://r.example.invalid/a.apk';
    const p = parseApkStore(enc.encode(JSON.stringify(bad)));
    expect(p.extensions).toEqual([]);
    expect(p.skipped).toBe(1);
  });
});
