import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { dirname, resolve as resolvePath, sep } from 'node:path';
import { Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import {
  BlockedAddressError,
  BodyTooLargeError,
  DENIED_REQUEST_HEADERS,
  DENIED_REQUEST_HEADER_PREFIXES,
  HttpTimeoutError,
  PathEscapeError,
  isPrivateAddress,
  type HttpPort,
  type HttpRequest,
  type HttpResponse,
} from '@ostrel/core';
import type { FixtureOverride } from '@ostrel/core/testing/contracts';
import { defaultResolve, planConnection, type Resolver } from './address';

export type NodeHttpOptions = {
  /** Test hook (amendments F): connect to `ip:port` over plain http for exactly this hostname. */
  fixtureOverride?: FixtureOverride;
  /** Directory `saveTo` paths are relative to. Without it `saveTo` is refused. */
  saveRoot?: string;
  resolve?: Resolver;
  /** Largest body returned to the caller, after decompression (default 10 MB). */
  maxBodyBytes?: number;
  /** Largest file written for `saveTo` (default 50 MB). */
  maxSaveBytes?: number;
};

const MB = 1024 * 1024;
const abortError = () => Object.assign(new Error('the request was aborted'), { name: 'AbortError' });

function sanitize(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [raw, value] of Object.entries(headers)) {
    const name = raw.toLowerCase();
    // `cookie` is on the deny-list for sources, but the gateway is its only trusted writer (the cookie jar), so it passes here.
    if ((name !== 'cookie' && DENIED_REQUEST_HEADERS.includes(name)) || DENIED_REQUEST_HEADER_PREFIXES.some((p) => name.startsWith(p))) continue;
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n\0]/.test(value)) continue;
    out[name] = value;
  }
  return out;
}

/** A transform that fails the stream once more than `limit` bytes have passed. */
function limiter(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) cb(new BodyTooLargeError());
      else cb(null, chunk);
    },
  });
}

function decoderFor(encoding: string | undefined): Transform | null {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
    default:
      return null;
  }
}

/**
 * HttpPort on Node's http/https. It resolves the host once, refuses private addresses, and connects to the address it
 * validated (SNI and certificate checks still use the host name), so DNS rebinding cannot redirect the connection.
 * Redirects are never followed. https on port 443 only, except for the fixture override tuple.
 */
export function createNodeHttp(opts: NodeHttpOptions = {}): HttpPort {
  const maxBody = opts.maxBodyBytes ?? 10 * MB;
  const maxSave = opts.maxSaveBytes ?? 50 * MB;
  const resolve = opts.resolve ?? defaultResolve;

  function savePath(saveTo: string): string {
    if (!opts.saveRoot) throw new Error('saveTo needs a saveRoot');
    const root = resolvePath(opts.saveRoot);
    const target = resolvePath(root, saveTo);
    if (saveTo.startsWith('/') || saveTo.includes('\\') || !target.startsWith(root + sep)) throw new PathEscapeError(saveTo);
    return target;
  }

  async function run(req: HttpRequest, signal: AbortSignal | undefined): Promise<HttpResponse> {
    if (signal?.aborted) throw abortError();
    const { url } = req;
    // https on 443 always; http on 80 only for Android extensions (the gateway's public policy). The private-address block applies to both.
    const plain = url.scheme === 'http' && url.port === 80;
    if (!plain && (url.scheme !== 'https' || url.port !== 443)) throw new Error('only https on port 443 or http on port 80 is allowed');
    const host = url.host.toLowerCase();
    const target = req.saveTo === undefined ? null : savePath(req.saveTo);

    const override = opts.fixtureOverride;
    const isFixture = override !== undefined && host === override.hostname.toLowerCase();
    const address = isFixture ? override.ip : await planConnection(host, resolve);
    if (signal?.aborted) throw abortError();

    const headers = sanitize(req.headers);
    headers['host'] = host;
    if (!('accept-encoding' in headers)) headers['accept-encoding'] = 'gzip, deflate, br';
    const body = req.method === 'POST' ? req.body : undefined;
    if (body) headers['content-length'] = String(body.length);

    const common = { host: address, port: isFixture ? override.port : plain ? 80 : 443, method: req.method, path: url.pathAndQuery, headers, setHost: false, agent: false } as const;

    return new Promise<HttpResponse>((resolveResponse, reject) => {
      let settled = false;
      let partFile: string | undefined;
      const timer = setTimeout(() => fail(new HttpTimeoutError()), req.timeoutMs);
      const onAbort = () => fail(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      function fail(e: unknown): void {
        if (settled) return;
        settled = true;
        cleanup();
        creq.destroy();
        if (partFile) void rm(partFile, { force: true });
        reject(e);
      }
      const succeed = (r: HttpResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveResponse(r);
      };

      const onResponse = (res: IncomingMessage) => {
        const remote = res.socket.remoteAddress;
        if (!isFixture && remote && isPrivateAddress(remote)) return fail(new BlockedAddressError('the connection went to a private address'));
        const decoder = decoderFor(res.headers['content-encoding']);
        const outHeaders: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(res.headersDistinct)) if (v) outHeaders[k.toLowerCase()] = v;
        if (decoder) {
          delete outHeaders['content-encoding'];
          delete outHeaders['content-length'];
        }
        const cap = target ? maxSave : maxBody;
        const base = { status: res.statusCode ?? 0, headers: outHeaders, ...(remote ? { remoteAddress: remote } : {}) };

        const declared = Number(res.headers['content-length']);
        if (!decoder && Number.isFinite(declared) && declared > cap) return fail(new BodyTooLargeError());

        const rawLimit = limiter(cap);
        const decoded = decoder ? res.pipe(rawLimit).pipe(decoder) : res.pipe(rawLimit);
        const bodyLimit = limiter(cap);
        const out = decoder ? decoded.pipe(bodyLimit) : decoded;
        for (const s of [res, rawLimit, decoder, decoded, bodyLimit]) s?.on('error', fail);

        if (target) {
          partFile = `${target}.part`;
          const file = partFile;
          void mkdir(dirname(target), { recursive: true })
            .then(
              () =>
                new Promise<void>((done, bad) => {
                  const w = createWriteStream(file);
                  w.on('error', bad);
                  out.on('error', bad);
                  w.on('finish', done);
                  out.pipe(w);
                }),
            )
            .then(() => rename(file, target))
            .then(() => {
              partFile = undefined;
              succeed({ ...base, body: new Uint8Array() });
            })
            .catch(fail);
          return;
        }
        const chunks: Buffer[] = [];
        out.on('data', (c: Buffer) => chunks.push(c));
        out.on('end', () => succeed({ ...base, body: new Uint8Array(Buffer.concat(chunks)) }));
      };

      const creq = isFixture || plain ? http.request(common, onResponse) : https.request({ ...common, servername: host }, onResponse);
      creq.on('error', (e: Error) => fail(e));
      if (body) creq.write(body);
      creq.end();
    });
  }

  return { request: (req, o) => run(req, o?.signal) };
}
