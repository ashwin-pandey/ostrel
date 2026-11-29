import { registerPlugin } from '@capacitor/core';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError, PathEscapeError, StorageFullError, type HttpPort, type HttpRequest } from '@ostrel/core';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';

/**
 * The native `Net` plugin (ios/App/App/NetPlugin.swift). It takes the address in parts (core already parsed and
 * checked it; the plugin rebuilds the URL itself and checks again), never a URL string, and has no proxy field.
 */
export type NetRequestOptions = {
  id: string;
  scheme: 'https';
  host: string;
  port: number;
  pathAndQuery: string;
  method: 'GET' | 'POST' | 'HEAD';
  headers: Record<string, string>;
  bodyBase64?: string;
  timeoutMs: number;
  /** App-relative path: the plugin writes the body there and returns an empty one. */
  saveTo?: string;
};

export type NetResponseResult = {
  status: number;
  headers: Record<string, string[]>;
  bodyBase64: string;
  remoteAddress?: string;
};

export interface NetPlugin {
  request(options: NetRequestOptions): Promise<NetResponseResult>;
  cancel(options: { id: string }): Promise<void>;
}

export const Net = registerPlugin<NetPlugin>('Net');

export type IosHttpOptions = { net?: NetPlugin; newId?: () => string };

let counter = 0;
const defaultId = () => `${Date.now().toString(36)}-${(++counter).toString(36)}`;

function abortError(): Error {
  return Object.assign(new Error('the request was aborted'), { name: 'AbortError' });
}

/** Maps the plugin's error codes (task 2.6) to the errors every HttpPort throws. */
function mapError(e: unknown): Error {
  const err = e as { code?: unknown; message?: unknown } | null;
  const message = typeof err?.message === 'string' ? err.message : 'request failed';
  switch (err?.code) {
    case 'BLOCKED_ADDRESS':
      return new BlockedAddressError(message);
    case 'TIMEOUT':
      return new HttpTimeoutError(message);
    case 'BODY_TOO_LARGE':
      return new BodyTooLargeError(message);
    case 'ABORTED':
      return abortError();
    case 'PATH_ESCAPE':
      return new PathEscapeError(message);
    case 'STORAGE_FULL':
      return new StorageFullError();
    default:
      return e instanceof Error ? e : new Error(message);
  }
}

/** HttpPort over the native Net plugin: bodies cross the bridge as base64 (10 MB cap), `saveTo` keeps them off it. */
export function createIosHttp(opts: IosHttpOptions = {}): HttpPort {
  const net = opts.net ?? Net;
  const newId = opts.newId ?? defaultId;

  return {
    async request(req: HttpRequest, o?: { signal?: AbortSignal }) {
      const signal = o?.signal;
      if (signal?.aborted) throw abortError();
      // Plain http (port 80) exists only for Android extensions under the gateway's public policy; the native plugin does not do it yet, so refuse.
      if (req.url.scheme !== 'https') throw new Error('plain http is not supported on this device yet');
      const id = newId();
      const call = net.request({
        id,
        scheme: req.url.scheme,
        host: req.url.host,
        port: req.url.port,
        pathAndQuery: req.url.pathAndQuery,
        method: req.method,
        headers: req.headers,
        ...(req.body ? { bodyBase64: bytesToBase64(req.body) } : {}),
        timeoutMs: req.timeoutMs,
        ...(req.saveTo !== undefined ? { saveTo: req.saveTo } : {}),
      });

      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        if (!signal) return;
        onAbort = () => {
          void net.cancel({ id }).catch(() => undefined);
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        const res = await Promise.race([call, aborted]);
        return {
          status: res.status,
          headers: res.headers,
          body: res.bodyBase64 ? base64ToBytes(res.bodyBase64) : new Uint8Array(),
          ...(res.remoteAddress ? { remoteAddress: res.remoteAddress } : {}),
        };
      } catch (e) {
        call.catch(() => undefined); // a rejection that lost the race is not an unhandled one
        throw mapError(e);
      } finally {
        if (onAbort) signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

/** The DEBUG launch argument that points the app at a fixture server: `-ostrel-fixture <hostname>=<ip>:<port>`. */
export const FIXTURE_ARGUMENT = '-ostrel-fixture';

export function parseFixtureArgument(args: readonly string[]): { hostname: string; ip: string; port: number } | null {
  const i = args.indexOf(FIXTURE_ARGUMENT);
  const value = i === -1 ? undefined : args[i + 1];
  const m = value === undefined ? null : /^([a-z0-9.-]+)=([0-9.]+):(\d{1,5})$/i.exec(value);
  if (!m) return null;
  const port = Number(m[3]);
  return port >= 1 && port <= 65535 ? { hostname: (m[1] as string).toLowerCase(), ip: m[2] as string, port } : null;
}
