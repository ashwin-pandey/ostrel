// Node-only test helpers: key pairs, deterministic zips, signed packages and repositories, esbuild bundling.
// Never re-exported from fakes.ts (core must stay platform-free; this file is reached through `@ostrel/core/testing/fixtures`).
import { createHash, randomBytes } from 'node:crypto';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha2.js';
import { build } from 'esbuild';
import { gzipSync, zipSync } from 'fflate';
import { bytesToBase64, fingerprint, signedMessage } from '@ostrel/shared';
import type { HttpRequest, HttpResponse } from '../ports';
import type { FakeHttp } from './fake-http';

ed.hashes.sha512 = sha512;

export type KeyPair = { privateKey: Uint8Array; publicKey: Uint8Array; publicKeyB64: string; signingKey: string };

/** A deterministic key pair when `seed` (32 bytes) is given, a random one otherwise. */
export function makeKeyPair(seed?: Uint8Array): KeyPair {
  const privateKey = seed ?? new Uint8Array(randomBytes(32));
  const publicKey = ed.getPublicKey(privateKey);
  return { privateKey, publicKey, publicKeyB64: bytesToBase64(publicKey), signingKey: fingerprint(publicKey) };
}

// 1980-01-01 in local time: fflate reads local date fields, so this gives the same DOS timestamp everywhere.
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

/**
 * Deterministic zip: fixed mtime, entries sorted by name. `lieAboutSize` rewrites the declared uncompressed size
 * of every entry that is larger than it, in both the local and the central headers.
 */
export function buildZip(files: Record<string, Uint8Array | string>, opts: { lieAboutSize?: number } = {}): Uint8Array {
  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = {};
  for (const name of Object.keys(files).sort()) {
    const data = files[name] as Uint8Array | string;
    entries[name] = typeof data === 'string' ? enc.encode(data) : data;
  }
  const zip = zipSync(entries, { mtime: FIXED_MTIME, level: 6 });
  if (opts.lieAboutSize !== undefined) patchDeclaredSizes(zip, opts.lieAboutSize);
  return zip;
}

function patchDeclaredSizes(zip: Uint8Array, lie: number): void {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let o = 0;
  while (v.getUint32(o, true) === 0x04034b50) {
    if (v.getUint32(o + 22, true) > lie) v.setUint32(o + 22, lie, true);
    o += 30 + v.getUint16(o + 26, true) + v.getUint16(o + 28, true) + v.getUint32(o + 18, true);
  }
  while (v.getUint32(o, true) === 0x02014b50) {
    if (v.getUint32(o + 24, true) > lie) v.setUint32(o + 24, lie, true);
    o += 46 + v.getUint16(o + 28, true) + v.getUint16(o + 30, true) + v.getUint16(o + 32, true);
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export type BuiltPackage = { zip: Uint8Array; sha256: string; manifest: Record<string, unknown> };

export function buildPackage(opts: { manifest: object; code: string; icon?: Uint8Array }): BuiltPackage {
  const files: Record<string, Uint8Array | string> = {
    'manifest.json': JSON.stringify(opts.manifest),
    'index.js': opts.code,
  };
  if (opts.icon) files['icon.png'] = opts.icon;
  const zip = buildZip(files);
  return { zip, sha256: sha256Hex(zip), manifest: opts.manifest as Record<string, unknown> };
}

/** base64 ed25519 signature over `signedMessage(id, version, sha256Hex)`. */
export function signPackage(privateKey: Uint8Array, id: string, version: number, sha256Hex: string): string {
  return bytesToBase64(ed.sign(signedMessage(id, version, sha256Hex), privateKey));
}

export type BuiltRepo = { index: Uint8Array; files: Record<string, Uint8Array> };

export function buildRepo(opts: {
  name: string;
  keys: KeyPair;
  packages: BuiltPackage[];
  hosts?: string[];
  gzip?: boolean;
  /** Lets a test corrupt an index entry after it has been signed correctly. */
  mutateEntry?: (entry: Record<string, unknown>, pkg: BuiltPackage) => Record<string, unknown>;
}): BuiltRepo {
  const files: Record<string, Uint8Array> = {};
  const sources = opts.packages.map((pkg) => {
    const m = pkg.manifest as { id: string; name: string; version: number; sdk: number; domains: string[]; contentWarning: string; contentType?: string; sources: unknown };
    const path = `pkg/${m.id}-${m.version}.zip`;
    files[path] = pkg.zip;
    const entry: Record<string, unknown> = {
      id: m.id,
      name: m.name,
      version: m.version,
      sdk: m.sdk,
      package: path,
      sha256: pkg.sha256,
      domains: m.domains,
      contentWarning: m.contentWarning,
      ...(m.contentType ? { contentType: m.contentType } : {}),
      signature: signPackage(opts.keys.privateKey, m.id, m.version, pkg.sha256),
      sources: m.sources,
    };
    return opts.mutateEntry ? opts.mutateEntry(entry, pkg) : entry;
  });
  const json = JSON.stringify({
    schema: 1,
    name: opts.name,
    publicKey: opts.keys.publicKeyB64,
    signingKey: opts.keys.signingKey,
    ...(opts.hosts ? { hosts: opts.hosts } : {}),
    sources,
  });
  const raw = new TextEncoder().encode(json);
  const index = opts.gzip ? gzipSync(raw, { mtime: 0 }) : raw;
  files[opts.gzip ? 'catalog.json.gz' : 'catalog.json'] = index;
  return { index, files };
}

/** Registers fake routes so that every file of the repo is served under `baseUrl` (an https URL ending in `/`). */
export function serveRepo(http: FakeHttp, baseUrl: string, repo: BuiltRepo): void {
  const base = new URL(baseUrl);
  for (const [path, body] of Object.entries(repo.files)) {
    const want = `${base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`}${path}`;
    http.route(
      (req: HttpRequest) => req.url.host === base.hostname && req.url.pathAndQuery === want,
      (): HttpResponse => ({ status: 200, headers: { 'content-type': ['application/octet-stream'] }, body }),
    );
  }
}

/**
 * Bundles a TypeScript or JavaScript source for a package's `index.js`. The sandbox built in T1.5 loads `index.js` as an
 * ES module and uses its default export, so tests use `format: 'esm'`; the default stays an IIFE that defines `__ostrel`
 * (the format the first plan draft described).
 */
export async function bundleSource(entryFile: string, opts: { format?: 'iife' | 'esm' } = {}): Promise<string> {
  const format = opts.format ?? 'iife';
  const out = await build({
    entryPoints: [entryFile],
    bundle: true,
    format,
    ...(format === 'iife' ? { globalName: '__ostrel' } : {}),
    target: 'es2020',
    write: false,
    logLevel: 'silent',
  });
  const file = out.outputFiles[0];
  if (!file) throw new Error('esbuild produced no output');
  return file.text;
}
