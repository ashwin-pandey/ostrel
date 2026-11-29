import { Unzip, UnzipInflate, UnzipPassThrough, type UnzipFile } from 'fflate';
import { PackageError } from './errors';

export const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
export const MAX_ENTRIES = 200;
export const MAX_CODE_BYTES = 2 * 1024 * 1024;
const PUSH_SLICE = 4096;
const ALLOWED = new Set(['manifest.json', 'index.js', 'icon.png']);

/** Number of entries according to the end-of-central-directory record, or null when there is none (not a zip). */
function declaredEntryCount(zip: Uint8Array): number | null {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  for (let o = zip.length - 22; o >= lowest; o--) {
    if (v.getUint32(o, true) === 0x06054b50) return v.getUint16(o + 10, true);
  }
  return null;
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Unpacks a source package with hard limits. Sizes declared in the archive are never trusted: a running byte
 * counter over the decompressed stream enforces the 20 MB total and the 2 MB limit for `index.js`.
 */
export async function extractPackage(zip: Uint8Array): Promise<{ manifest: Uint8Array; code: Uint8Array; icon?: Uint8Array }> {
  const hasLocalHeader = zip.length >= 4 && zip[0] === 0x50 && zip[1] === 0x4b && zip[2] === 0x03 && zip[3] === 0x04;
  const declared = declaredEntryCount(zip);
  if (!hasLocalHeader || declared === null) throw new PackageError('NOT_ZIP', 'the package is not a zip archive');
  if (declared > MAX_ENTRIES) throw new PackageError('TOO_MANY_ENTRIES', `the package has more than ${MAX_ENTRIES} entries`);

  const seen = new Set<string>();
  const out = new Map<string, Uint8Array>();
  let total = 0;

  try {
    const unzip = new Unzip((file: UnzipFile) => {
      if (seen.size >= MAX_ENTRIES) throw new PackageError('TOO_MANY_ENTRIES', `the package has more than ${MAX_ENTRIES} entries`);
      const name = file.name;
      if (!ALLOWED.has(name) || seen.has(name.toLowerCase())) throw new PackageError('BAD_NAME', 'the package contains an unexpected file name');
      seen.add(name.toLowerCase());
      const chunks: Uint8Array[] = [];
      let size = 0;
      file.ondata = (err, chunk, final) => {
        if (err) throw err;
        size += chunk.length;
        total += chunk.length;
        if (total > MAX_UNPACKED_BYTES) throw new PackageError('TOO_BIG', 'the package unpacks to more than 20 MB');
        if (name === 'index.js' && size > MAX_CODE_BYTES) throw new PackageError('CODE_TOO_BIG', 'index.js is larger than 2 MB');
        chunks.push(chunk);
        if (final) out.set(name, concat(chunks, size));
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    unzip.register(UnzipPassThrough);
    // fflate inflates a whole pushed buffer before calling `ondata`, so the caps above only bound memory if the archive
    // goes in small slices (4 KB of deflate expands to about 4 MB at worst); a cap hit throws out of `push`.
    for (let at = 0; at < zip.length; at += PUSH_SLICE) unzip.push(zip.subarray(at, at + PUSH_SLICE), at + PUSH_SLICE >= zip.length);
  } catch (e) {
    if (e instanceof PackageError) throw e;
    throw new PackageError('NOT_ZIP', 'the package archive is damaged');
  }

  const manifest = out.get('manifest.json');
  const code = out.get('index.js');
  if (!manifest || !code) throw new PackageError('MISSING_FILE', 'the package needs manifest.json and index.js');
  const icon = out.get('icon.png');
  return icon ? { manifest, code, icon } : { manifest, code };
}
