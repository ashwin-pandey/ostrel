import type { Ports, JvmNetRequest, JvmNetResponse, JvmWebViewEvent } from '../ports';
import type { CallBudget } from '../net/budget';
import { createCookieJar } from '../net/cookie-jar';
import type { Gateway } from '../net/gateway';
import { parsePublicUrl } from '../net/url';

/** Most distinct hosts remembered per source; further new hosts are still allowed, just not listed. */
export const MAX_CONTACTED_DOMAINS = 500;
const METHODS = ['GET', 'POST', 'HEAD'];
const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

export type JvmCallContext = { sourceId: number; budget: CallBudget; signal: AbortSignal };

export interface JvmBridge {
  /** Makes a running call known to the network handler under `callId`; returns the function that removes it. */
  register(callId: string, ctx: JvmCallContext): () => void;
  /** Installs the handlers on the port; returns the function that removes them. */
  attach(): () => void;
}

/**
 * The core side of the JVM's network and WebView channel (decision D8). Every request the JVM makes arrives here and goes
 * through the gateway under the public policy, so the private-address block, redirect rules, cookie jar, rate limit and
 * the per-call budgets apply to Android extensions as they do to JavaScript sources. Nothing here opens a connection.
 */
export function createJvmBridge(ports: Ports, deps: { gateway: Gateway }): JvmBridge {
  const { db, clock } = ports;
  const running = new Map<string, JvmCallContext>();

  async function logContact(sourceId: number, host: string): Promise<void> {
    const now = clock.now().getTime();
    await db.transaction(async (tx) => {
      const known = (await tx.query<{ n: number }>('SELECT COUNT(*) AS n FROM source_contacted_domain WHERE source_id = ? AND domain != ?', [sourceId, host]))[0]?.n ?? 0;
      const exists = (await tx.query('SELECT 1 FROM source_contacted_domain WHERE source_id = ? AND domain = ?', [sourceId, host])).length > 0;
      if (!exists && known >= MAX_CONTACTED_DOMAINS) return;
      await tx.exec(
        'INSERT INTO source_contacted_domain(source_id, domain, first_at, last_at) VALUES (?,?,?,?) ON CONFLICT(source_id, domain) DO UPDATE SET count = count + 1, last_at = excluded.last_at',
        [sourceId, host, now, now],
      );
    });
  }

  async function handleNet(req: JvmNetRequest, opts: { signal: AbortSignal }): Promise<JvmNetResponse> {
    const call = req.callId === undefined ? undefined : running.get(req.callId);
    if (!call) throw new Error('the call this request belongs to is not running');
    if (!METHODS.includes(req.method)) throw new Error('method must be GET, POST or HEAD');
    if (req.body && req.body.length > MAX_REQUEST_BODY_BYTES) throw new Error('request body is too large (limit 2 MB)');
    const signal = AbortSignal.any([call.signal, opts.signal]);
    const res = await deps.gateway.request(
      call.sourceId,
      { url: req.url, method: req.method as 'GET' | 'POST' | 'HEAD', headers: req.headers, ...(req.body ? { body: req.body } : {}) },
      { domains: [], permissions: [], budget: call.budget, signal, policy: 'public', onContact: (host) => logContact(call.sourceId, host) },
    );
    return { status: res.status, headers: res.headers, body: res.body };
  }

  /** The source a (package, source id) pair names, when it is an installed and trusted Android extension. */
  async function sourceFor(pkg: string, sourceKey: string | undefined): Promise<number | null> {
    if (sourceKey === undefined) return null;
    const row = (
      await db.query<{ id: number }>("SELECT s.id FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id WHERE p.pkg_id = ? AND s.key = ? AND p.backend = 'jvm' AND p.enabled = 1 AND p.trusted_at IS NOT NULL", [pkg, sourceKey])
    )[0];
    return row?.id ?? null;
  }

  async function handleWebView(event: JvmWebViewEvent): Promise<void> {
    if (event.kind !== 'solved' || !('cookies' in event) || event.pkg === undefined) return;
    try {
      const sourceId = await sourceFor(event.pkg, event.sourceKey);
      if (sourceId === null) return;
      const url = parsePublicUrl(event.url ?? '');
      await createCookieJar(ports, sourceId, [], { anyDomain: true }).storeFromWebView(url, event.cookies);
    } catch {
      // A bad event is dropped; the host's retry then simply fails again and the call reports it.
    }
  }

  return {
    register(callId, ctx) {
      running.set(callId, ctx);
      return () => {
        running.delete(callId);
      };
    },
    attach() {
      const jvm = ports.jvm;
      if (!jvm) return () => undefined;
      jvm.setNetworkHandler(handleNet);
      const off = jvm.onWebViewEvent(handleWebView);
      return () => {
        jvm.setNetworkHandler(null);
        off();
      };
    },
  };
}
