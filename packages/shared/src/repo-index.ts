import { Gunzip } from 'fflate';
import { z } from 'zod';
import { base64ToBytes, fingerprint, isBase64 } from './fingerprint';
import {
  ContentTypeSchema,
  ContentWarningSchema,
  DomainListSchema,
  PackageIdSchema,
  PositiveIntSchema,
  SubSourceListSchema,
} from './source-types';

/** Largest repository index accepted, before and after decompression. */
export const MAX_INDEX_BYTES = 5 * 1024 * 1024;

export type RepoIndexErrorCode = 'BAD_JSON' | 'UNSUPPORTED_SCHEMA' | 'INVALID' | 'BAD_KEY' | 'TOO_LARGE';

export class RepoIndexError extends Error {
  readonly code: RepoIndexErrorCode;
  constructor(code: RepoIndexErrorCode, message: string) {
    super(message);
    this.name = 'RepoIndexError';
    this.code = code;
  }
}

const Base64Schema = z.string().min(1).max(4096).refine(isBase64, 'not valid base64');

export const IndexSourceSchema = z.object({
  id: PackageIdSchema,
  name: z.string().min(1).max(200),
  version: PositiveIntSchema,
  sdk: PositiveIntSchema,
  /** Package location: absolute https URL or a path relative to the index URL. Resolved and checked by the installer. */
  package: z.string().min(1).max(512),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'not a sha256 hex digest'),
  icon: z.string().min(1).max(512).optional(),
  domains: DomainListSchema,
  contentWarning: ContentWarningSchema,
  /** What the source provides; defaults to manga when omitted. Must match between index and manifest. */
  contentType: ContentTypeSchema.default('manga'),
  /** base64 ed25519 signature over the signed message (see amendments, section B). Exactly 64 bytes. */
  signature: Base64Schema.refine((s) => base64ToBytes(s).length === 64, 'signature must be 64 bytes'),
  sources: SubSourceListSchema,
});
export type IndexSource = z.infer<typeof IndexSourceSchema>;

export const RepoIndexSchema = z.object({
  schema: z.literal(1),
  name: z.string().min(1).max(200),
  badgeLabel: z.string().max(32).optional(),
  contact: z.object({ website: z.string().max(2048).startsWith('https://') }).optional(),
  /** base64 ed25519 public key, 32 bytes. */
  publicKey: Base64Schema,
  /** sha256 hex of the public key bytes; the identity pinned when the repository is added. */
  signingKey: z.string().regex(/^[0-9a-f]{64}$/, 'not a sha256 hex digest'),
  /** Optional extra hosts packages may be downloaded from, besides the index host. */
  hosts: DomainListSchema.optional(),
  sources: z.array(IndexSourceSchema).max(2000),
});
export type RepoIndex = z.infer<typeof RepoIndexSchema>;

const GUNZIP_SLICE = 4096;

export function gunzipCapped(data: Uint8Array, cap: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stream = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > cap) throw new RepoIndexError('TOO_LARGE', 'repository index is too large after decompression');
    chunks.push(chunk);
  });
  try {
    // fflate inflates a whole pushed buffer before calling back, so the cap only bounds memory if the input goes in
    // small slices (a slice of 4 KB expands to about 4 MB at worst) and the counter is checked after each one.
    for (let at = 0; at < data.length || at === 0; at += GUNZIP_SLICE) stream.push(data.subarray(at, at + GUNZIP_SLICE), at + GUNZIP_SLICE >= data.length);
  } catch (e) {
    if (e instanceof RepoIndexError) throw e;
    throw new RepoIndexError('INVALID', 'repository index is not valid gzip data');
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Parse repository index bytes (plain JSON or gzip). Pure: no network, no clock.
 * Throws {@link RepoIndexError} with a stable `code`.
 */
export function parseRepoIndex(bytes: Uint8Array): RepoIndex {
  if (bytes.length > MAX_INDEX_BYTES) throw new RepoIndexError('TOO_LARGE', 'repository index is too large');
  const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const raw = isGzip ? gunzipCapped(bytes, MAX_INDEX_BYTES) : bytes;

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new RepoIndexError('BAD_JSON', 'repository index is not valid JSON');
  }

  if (typeof json === 'object' && json !== null && 'schema' in json) {
    const schema = (json as { schema: unknown }).schema;
    if (typeof schema === 'number' && schema !== 1) {
      throw new RepoIndexError('UNSUPPORTED_SCHEMA', `unsupported index schema ${schema}`);
    }
  }

  const parsed = RepoIndexSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RepoIndexError('INVALID', `invalid repository index at ${issue?.path.join('.') ?? '?'}: ${issue?.message ?? ''}`);
  }
  const index = parsed.data;

  const key = base64ToBytes(index.publicKey);
  if (key.length !== 32) throw new RepoIndexError('BAD_KEY', 'publicKey must be 32 bytes');
  if (fingerprint(key) !== index.signingKey) {
    throw new RepoIndexError('BAD_KEY', 'signingKey does not match the fingerprint of publicKey');
  }
  return index;
}
