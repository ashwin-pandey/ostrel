import { DOMAIN_RE } from '@ostrel/shared';
import { JVM_HEAP_DEFAULT_MB, JVM_HEAP_MAX_MB, JVM_HEAP_MIN_MB, type ContactedDomain, type SourceService } from '../core-api';
import type { Ports } from '../ports';
import { PkgNotFoundError } from './errors';

const STRICT_KEY = 'jvm.strictMode';
const HEAP_KEY = 'jvm.heapLimitMb';
/** Hosts remembered per source (shared with the contacted-domain log). */
const MAX_HOSTS = 500;

/** Second-level labels that usually sit under a two-letter country code (`example.co.uk`). There is no public-suffix list here. */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'ne', 'or', 'go']);

/** The registrable domain: the last two labels, or the last three under `co.uk`-shaped endings. An approximation, stated as one. */
export function registrableDomain(host: string): string {
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const tld = labels[labels.length - 1] as string;
  const second = labels[labels.length - 2] as string;
  const keep = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

const hostOfUrl = (url: string | null): string | null => {
  if (!url) return null;
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url.trim());
  return m ? (m[1] as string).toLowerCase() : null;
};

type JvmSettings = Pick<SourceService, 'contactedDomains' | 'approveHost' | 'revokeHost' | 'jvmStrictMode' | 'setJvmStrictMode' | 'jvmHeapLimitMb' | 'setJvmHeapLimitMb'>;

export type HostPolicy = JvmSettings & {
  /** The decision and the log for one request of a source: `admit` refuses (and records as pending) in strict mode, `onContact` counts. */
  hooks(sourceId: number): { admit: (host: string) => Promise<boolean>; onContact: (host: string) => Promise<void> };
};

/** Strict mode, the allowed set, approvals and the contacted-domain list for Android packages (ITT-98 L16). */
export function createHostPolicy(ports: Ports): HostPolicy {
  const { db, clock } = ports;

  const setting = async (key: string) => (await db.query<{ value: string }>('SELECT value FROM app_setting WHERE key = ?', [key]))[0]?.value;
  const putSetting = (key: string, value: string) => db.exec('INSERT INTO app_setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  const strict = async () => (await setting(STRICT_KEY)) === '1';

  /** The registrable domains of the home hosts of a package's sources (from the repository index). */
  async function baseDomains(pkgRowId: number): Promise<Set<string>> {
    const rows = await db.query<{ home_url: string | null }>('SELECT home_url FROM source WHERE source_pkg_id = ?', [pkgRowId]);
    const out = new Set<string>();
    for (const r of rows) {
      const h = hostOfUrl(r.home_url);
      if (h) out.add(registrableDomain(h));
    }
    return out;
  }
  const inBase = (host: string, bases: Set<string>) => [...bases].some((d) => host === d || host.endsWith(`.${d}`));
  const approved = async (pkgRowId: number) => new Set((await db.query<{ host: string }>('SELECT host FROM source_pkg_host WHERE source_pkg_id = ?', [pkgRowId])).map((r) => r.host));

  async function pkgOfSource(sourceId: number): Promise<number | null> {
    return (await db.query<{ source_pkg_id: number }>('SELECT source_pkg_id FROM source WHERE id = ?', [sourceId]))[0]?.source_pkg_id ?? null;
  }
  async function androidPackage(pkgRowId: number): Promise<void> {
    const row = (await db.query<{ backend: string }>('SELECT backend FROM source_pkg WHERE id = ?', [pkgRowId]))[0];
    if (!row) throw new PkgNotFoundError(pkgRowId);
    if (row.backend !== 'jvm') throw new Error('only Android extensions have an allowed host list');
  }

  async function record(sourceId: number, host: string, state: 'seen' | 'pending'): Promise<void> {
    const now = clock.now().getTime();
    await db.transaction(async (tx) => {
      const exists = (await tx.query('SELECT 1 FROM source_contacted_domain WHERE source_id = ? AND domain = ?', [sourceId, host])).length > 0;
      if (!exists && ((await tx.query<{ n: number }>('SELECT COUNT(*) AS n FROM source_contacted_domain WHERE source_id = ?', [sourceId]))[0]?.n ?? 0) >= MAX_HOSTS) return;
      await tx.exec(
        'INSERT INTO source_contacted_domain(source_id, domain, first_at, last_at, state) VALUES (?,?,?,?,?) ON CONFLICT(source_id, domain) DO UPDATE SET count = count + 1, last_at = excluded.last_at, state = excluded.state',
        [sourceId, host, now, now, state],
      );
    });
  }

  return {
    hooks(sourceId) {
      return {
        async admit(host) {
          if (!(await strict())) return true;
          const pkg = await pkgOfSource(sourceId);
          if (pkg !== null && (inBase(host, await baseDomains(pkg)) || (await approved(pkg)).has(host))) return true;
          await record(sourceId, host, 'pending');
          return false;
        },
        onContact: (host) => record(sourceId, host, 'seen'),
      };
    },

    async contactedDomains(pkgRowId): Promise<ContactedDomain[]> {
      await androidPackage(pkgRowId);
      const rows = await db.query<{ domain: string; count: number; last_at: number; state: 'seen' | 'pending' }>(
        'SELECT c.domain, c.count, c.last_at, c.state FROM source_contacted_domain c JOIN source s ON s.id = c.source_id WHERE s.source_pkg_id = ?',
        [pkgRowId],
      );
      const bases = await baseDomains(pkgRowId);
      const ok = await approved(pkgRowId);
      const byHost = new Map<string, ContactedDomain>();
      for (const r of rows) {
        const allowed = inBase(r.domain, bases) || ok.has(r.domain);
        const state: ContactedDomain['state'] = allowed ? 'allowed' : r.state === 'pending' ? 'pending' : 'seen';
        const prev = byHost.get(r.domain);
        if (!prev) byHost.set(r.domain, { host: r.domain, count: r.count, lastAt: r.last_at, state });
        else byHost.set(r.domain, { host: r.domain, count: prev.count + r.count, lastAt: Math.max(prev.lastAt, r.last_at), state: prev.state === 'pending' || state === 'pending' ? (allowed ? 'allowed' : 'pending') : state });
      }
      return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host));
    },

    async approveHost(pkgRowId, host) {
      await androidPackage(pkgRowId);
      const h = host.trim().toLowerCase();
      if (!DOMAIN_RE.test(h) || h.includes('*') || /^\d+(\.\d+){3}$/.test(h)) throw new Error('approve a plain host name, without scheme, port, path or wildcard');
      await db.exec('INSERT OR IGNORE INTO source_pkg_host(source_pkg_id, host, approved_at) VALUES (?,?,?)', [pkgRowId, h, clock.now().getTime()]);
    },

    async revokeHost(pkgRowId, host) {
      await androidPackage(pkgRowId);
      const h = host.trim().toLowerCase();
      if (inBase(h, await baseDomains(pkgRowId))) throw new Error('this host belongs to the extension\'s own sites and cannot be revoked');
      await db.exec('DELETE FROM source_pkg_host WHERE source_pkg_id = ? AND host = ?', [pkgRowId, h]);
    },

    jvmStrictMode: strict,
    setJvmStrictMode: (on) => putSetting(STRICT_KEY, on ? '1' : '0'),

    async jvmHeapLimitMb() {
      const n = Number(await setting(HEAP_KEY));
      return Number.isInteger(n) && n >= JVM_HEAP_MIN_MB && n <= JVM_HEAP_MAX_MB ? n : JVM_HEAP_DEFAULT_MB;
    },

    async setJvmHeapLimitMb(mb) {
      if (!Number.isInteger(mb) || mb < JVM_HEAP_MIN_MB || mb > JVM_HEAP_MAX_MB) throw new RangeError(`the JVM heap limit must be a whole number from ${JVM_HEAP_MIN_MB} to ${JVM_HEAP_MAX_MB} MB`);
      await putSetting(HEAP_KEY, String(mb));
      const status = await ports.jvm?.status();
      const live = status && (status.state === 'running' || status.state === 'starting');
      return { restartNeeded: Boolean(live && status.heapLimitMb !== mb) };
    },
  };
}
