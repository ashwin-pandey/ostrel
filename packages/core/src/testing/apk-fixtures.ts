import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { gzipSync } from 'fflate';
import type { JvmInstalled } from '../ports';
import type { FakeHttp } from './fake-http';

// Test fixtures for APK repositories: a protobuf store encoder and a server. Only example.invalid names.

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

export const APK_SIGNER = 'ab'.repeat(32);
export const APK_BASE = 'https://apk-repo.example.invalid/main';

export type ApkFixture = {
  pkg: string;
  name?: string;
  versionCode: number;
  libVersion?: string;
  warning?: 1 | 2 | 3;
  sources?: { id: number; name: string; lang: string; home?: string }[];
  /** The bytes served at the APK address; the fixture's hash is of these. */
  bytes?: Uint8Array;
  /** What the fake JVM reports when it inspects the file. */
  signer?: string;
  androidPermissions?: string[];
};

export const apkUrlOf = (f: ApkFixture) => `${APK_BASE}/apk/${f.pkg}-${f.versionCode}.apk`;
export const apkBytesOf = (f: ApkFixture) => f.bytes ?? enc.encode(`apk ${f.pkg} ${f.versionCode}`);
export const apkShaOf = (f: ApkFixture) => bytesToHex(sha256(apkBytesOf(f)));

export function buildApkStore(opts: { name?: string; signer?: string; extensions: ApkFixture[]; gzip?: boolean }): Uint8Array {
  const list = opts.extensions.flatMap((f) =>
    msg(1, [
      ...str(1, `Tachiyomi: ${f.name ?? f.pkg}`),
      ...str(2, f.pkg),
      ...msg(3, [...str(1, apkUrlOf(f)), ...str(2, `${APK_BASE}/icon/${f.pkg}.png`)]),
      ...str(4, f.libVersion ?? '1.5'),
      ...num(5, f.versionCode),
      ...str(6, `1.5.${f.versionCode}`),
      ...num(7, f.warning ?? 1),
      ...(f.sources ?? [{ id: 42, name: f.name ?? f.pkg, lang: 'en' }]).flatMap((s) => msg(8, [...num(1, s.id), ...str(2, s.name), ...str(3, s.lang), ...str(4, s.home ?? 'http://site.example.invalid/')])),
    ]),
  );
  const bytes = new Uint8Array([...str(1, opts.name ?? 'Example APK Store'), ...str(2, 'EX'), ...str(3, opts.signer ?? APK_SIGNER), ...msg(4, str(1, 'https://apk-repo.example.invalid/')), ...msg(101, list)]);
  return opts.gzip === false ? bytes : gzipSync(bytes);
}

export type ApkServerState = { store: Uint8Array; extensions: ApkFixture[]; fail?: Set<string> };
export type ApkServer = { state: ApkServerState };

/** Serves `<BASE>/index.bin` and the APKs of `state.extensions`. Change `state` between calls to change what the "server" serves. */
export function serveApkRepo(http: FakeHttp, state: ApkServer['state']): ApkServer {
  http.route(
    (r) => r.url.host === 'apk-repo.example.invalid',
    (r) => {
      const path = r.url.pathAndQuery;
      if (state.fail?.has(path)) return { status: 500, headers: {}, body: new Uint8Array() };
      if (path === '/main/index.bin') return { status: 200, headers: {}, body: state.store };
      const hit = state.extensions.find((f) => path === `/main/apk/${f.pkg}-${f.versionCode}.apk`);
      if (hit) return { status: 200, headers: {}, body: apkBytesOf(hit) };
      return { status: 404, headers: {}, body: new Uint8Array() };
    },
  );
  return { state };
}

/** What the fake JVM answers for a staged APK: look the fixture up by the file name the installer wrote. */
export function inspectFor(extensions: () => ApkFixture[], signer = APK_SIGNER): (path: string) => JvmInstalled {
  return (path) => {
    const f = extensions().find((e) => path.includes(`${e.pkg}-${e.versionCode}`) || path.includes(`/${e.pkg}/${e.versionCode}/`));
    if (!f) throw new Error(`the fake JVM does not know ${path}`);
    return { pkg: f.pkg, versionCode: f.versionCode, libVersion: Number((f.libVersion ?? '1.5').replace('.', '')), signerSha256: f.signer ?? signer, androidPermissions: f.androidPermissions ?? [], sources: (f.sources ?? []).map((s) => ({ key: String(s.id), name: s.name, lang: s.lang })) };
  };
}
