import { BlockedAddressError, InsecureAddressError, type Ports, type JvmNetRequest, type JvmNetResponse, type JvmWebViewEvent } from '../ports';
import type { SourceCallState } from '../core-api';
import { GatewayError } from '../net/errors';
import type { SourceRefusalCode } from './errors';
import type { CallBudget } from '../net/budget';
import { createCookieJar, type ImportedCookie } from '../net/cookie-jar';
import type { Gateway } from '../net/gateway';
import { parsePublicUrl } from '../net/url';
import type { HostPolicy } from './host-policy';

const METHODS = ['GET', 'POST', 'HEAD'];
const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

export type JvmCallContext = {
  sourceId: number;
  budget: CallBudget;
  signal: AbortSignal;
  /** Answers this call's requests instead of the bridge's own gateway (image loads use a higher request rate). */
  gateway?: Gateway;
};

/** Responses above this go to a file (the jar uses the same threshold for the frame). */
export const INLINE_BODY_MAX = 64 * 1024;
export const NET_BODY_DIR = 'jvm-net';

export interface JvmBridge {
  /** Makes a running call known to the network handler under `callId`; returns the function that removes it. */
  register(callId: string, ctx: JvmCallContext): () => void;
  /** Installs the handlers on the port; returns the function that removes them. */
  attach(): () => void;
  /** The reason the app refused a request of this call (once; it is forgotten after it is read), if it refused one. */
  takeRefusal(callId: string): SourceRefusalCode | undefined;
  /** Tells when a source starts or stops waiting for a site verification. Returns the unsubscribe function. */
  onCallState(listener: (e: SourceCallState) => void): () => void;
  /** The sources with a call in a verification right now. */
  verifyingSources(): number[];
  /** The strict-mode check and the contacted-domain recorder for a source, for callers that go through the gateway themselves. */
  hooks(sourceId: number): { admit: (host: string) => Promise<boolean>; onContact: (host: string) => Promise<void> };
}

/**
 * The core side of the JVM's network and WebView channel (decision D8). Every request the JVM makes arrives here and goes
 * through the gateway under the public policy, so the private-address block, redirect rules, cookie jar, rate limit and
 * the per-call budgets apply to Android extensions as they do to JavaScript sources. Nothing here opens a connection.
 */
export function createJvmBridge(ports: Ports, deps: { gateway: Gateway; policy: HostPolicy }): JvmBridge {
  const { db } = ports;
  const running = new Map<string, JvmCallContext>();
  /** Calls in a verification (callId to source id), and who wants to hear about it. */
  const verifying = new Map<string, number>();
  const stateListeners = new Set<(e: SourceCallState) => void>();
  const isVerifying = (sourceId: number) => [...verifying.values()].includes(sourceId);
  const tell = (e: SourceCallState) => {
    for (const l of [...stateListeners]) {
      try {
        l(e);
      } catch {
        /* one bad listener must not stop the others */
      }
    }
  };
  function setVerifying(callId: string, on: boolean, knownSource?: number): void {
    const sourceId = knownSource ?? running.get(callId)?.sourceId;
    if (sourceId === undefined) return;
    const before = isVerifying(sourceId);
    if (on) verifying.set(callId, sourceId);
    else verifying.delete(callId);
    const after = isVerifying(sourceId);
    if (before !== after) tell({ sourceId, state: after ? 'verifying' : 'working' });
  }
  const refusals = new Map<string, SourceRefusalCode>();
  const MAX_REFUSALS = 200;

  function refusalOf(e: unknown): SourceRefusalCode | undefined {
    if (e instanceof BlockedAddressError) return 'BLOCKED_PRIVATE';
    if (e instanceof InsecureAddressError) return 'INSECURE_ADDRESS';
    if (e instanceof GatewayError) return e.code === 'BLOCKED_STRICT' ? 'BLOCKED_STRICT' : e.code === 'DOWNGRADE' ? 'DOWNGRADE' : undefined;
    return undefined;
  }

  async function handleNet(req: JvmNetRequest, opts: { signal: AbortSignal }): Promise<JvmNetResponse> {
    const call = req.callId === undefined ? undefined : running.get(req.callId);
    if (!call) throw new Error('the call this request belongs to is not running');
    if (!METHODS.includes(req.method)) throw new Error('method must be GET, POST or HEAD');
    if (req.body && req.body.length > MAX_REQUEST_BODY_BYTES) throw new Error('request body is too large (limit 2 MB)');
    const signal = AbortSignal.any([call.signal, opts.signal]);
    let res;
    try {
      res = await (call.gateway ?? deps.gateway).request(
        call.sourceId,
        { url: req.url, method: req.method as 'GET' | 'POST' | 'HEAD', headers: req.headers, ...(req.body ? { body: req.body } : {}) },
        { domains: [], permissions: [], budget: call.budget, signal, policy: 'public', ...deps.policy.hooks(call.sourceId) },
      );
    } catch (e) {
      const why = refusalOf(e);
      // Only while the call is still running: a refusal that arrives after the call ended belongs to nobody.
      if (why && req.callId !== undefined && running.has(req.callId)) {
        if (refusals.size >= MAX_REFUSALS) refusals.delete(refusals.keys().next().value as string);
        refusals.set(req.callId, why);
      }
      throw e;
    }
    // The call got an answer after the refusal: if it fails later, that is not because of the refusal.
    if (req.callId !== undefined) refusals.delete(req.callId);
    if (res.body.length <= INLINE_BODY_MAX) return { status: res.status, headers: res.headers, body: res.body };
    // A large body goes to a file so it does not cross the channel; the adapter hands it over and deletes it.
    const bodyPath = `${NET_BODY_DIR}/${globalThis.crypto.randomUUID()}`;
    await ports.files.write(bodyPath, res.body);
    return { status: res.status, headers: res.headers, body: new Uint8Array(), bodyPath };
  }

  /** The source a (package, source id) pair names, when it is an installed and trusted Android extension. */
  async function sourceFor(pkg: string, sourceKey: string | undefined): Promise<number | null> {
    if (sourceKey === undefined) return null;
    const row = (
      await db.query<{ id: number }>("SELECT s.id FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id WHERE p.pkg_id = ? AND s.key = ? AND p.backend = 'jvm' AND p.enabled = 1 AND p.trusted_at IS NOT NULL", [pkg, sourceKey])
    )[0];
    return row?.id ?? null;
  }

  type Solved = { callId?: string; pkg?: string; sourceKey?: string; url: string; cookies: unknown[] };
  const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

  /** The solved payload, whether the adapter put it at the top of the event or under `data` (the iOS adapter does the latter). */
  function solvedOf(event: JvmWebViewEvent): Solved | null {
    const top = obj(event);
    const d = top && Array.isArray(top['cookies']) ? top : obj(top?.['data']);
    if (!d || typeof d['url'] !== 'string' || !Array.isArray(d['cookies'])) return null;
    const pick = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : top && typeof top[k] === 'string' ? (top[k] as string) : undefined);
    const out: Solved = { url: d['url'] as string, cookies: d['cookies'] as unknown[] };
    const callId = pick('callId');
    const pkg = pick('pkg');
    const sourceKey = pick('sourceKey');
    if (callId !== undefined) out.callId = callId;
    if (pkg !== undefined) out.pkg = pkg;
    if (sourceKey !== undefined) out.sourceKey = sourceKey;
    return out;
  }

  const asCookie = (c: unknown): ImportedCookie | null => {
    const o = obj(c);
    if (!o || typeof o['name'] !== 'string' || typeof o['value'] !== 'string' || typeof o['domain'] !== 'string' || typeof o['path'] !== 'string' || typeof o['secure'] !== 'boolean') return null;
    const expires = o['expires'];
    if (expires !== null && (typeof expires !== 'number' || !Number.isFinite(expires))) return null;
    return { name: o['name'], value: o['value'], domain: o['domain'], path: o['path'], secure: o['secure'], expires };
  };

  async function handleWebView(event: JvmWebViewEvent): Promise<void> {
    if (event.kind === 'solve' && 'state' in event) {
      setVerifying(event.callId, event.state === 'started');
      return;
    }
    if (event.kind !== 'solved') return;
    const solved = solvedOf(event);
    if (!solved) return;
    try {
      // A running call names its own source; only without a call id is the package and source id looked up (and must be trusted).
      const sourceId = solved.callId !== undefined ? (running.get(solved.callId)?.sourceId ?? null) : solved.pkg !== undefined ? await sourceFor(solved.pkg, solved.sourceKey) : null;
      if (sourceId === null) return;
      const url = parsePublicUrl(solved.url);
      if (!(await deps.policy.hooks(sourceId).admit(url.host))) return; // strict mode: not an allowed host
      const cookies = solved.cookies.map(asCookie).filter((c): c is ImportedCookie => c !== null);
      await createCookieJar(ports, sourceId, [], { anyDomain: true }).storeFromWebView(url, cookies);
    } catch {
      // A bad event is dropped; the host's retry then simply fails again and the call reports it.
    }
  }

  return {
    register(callId, ctx) {
      running.set(callId, ctx);
      return () => {
        // A call that ends in the middle of a verification (no `ended` event) must not leave its source marked.
        if (verifying.has(callId)) setVerifying(callId, false, running.get(callId)?.sourceId ?? verifying.get(callId));
        running.delete(callId);
      };
    },
    takeRefusal(callId) {
      const why = refusals.get(callId);
      refusals.delete(callId);
      return why;
    },
    onCallState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    verifyingSources: () => [...new Set(verifying.values())],
    hooks: (sourceId) => deps.policy.hooks(sourceId),
    attach() {
      const jvm = ports.jvm;
      if (!jvm) return () => undefined;
      void ports.files.removeRecursive(NET_BODY_DIR).catch(() => undefined); // files a crashed run left behind
      jvm.setNetworkHandler(handleNet);
      const off = jvm.onWebViewEvent(handleWebView);
      return () => {
        jvm.setNetworkHandler(null);
        off();
      };
    },
  };
}
