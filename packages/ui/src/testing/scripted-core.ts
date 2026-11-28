import { createCore, type Core, type CoreOptions } from '@ostrel/core';
import { createFakePorts, type FakePorts } from '@ostrel/core/testing';

/** What a scripted source answers for one call: a value is returned, a function may throw or compute. */
export type Script = (call: { method: string; args: unknown[] }) => unknown;

export type ScriptedSource = { id: number; key: string; name: string; lang: string; pinned?: boolean; contentWarning?: 'safe' | 'mixed' | 'nsfw'; script: Script };

const SIGNING_KEY = 'a'.repeat(64);

/**
 * A real Core (real invoker, validation, BrowseService, LibraryService, database) on fake ports. Only the sandbox is
 * replaced: the runner answers each source call from its script instead of running a package. Every source is its own
 * installed, trusted package so that one can be disabled or fail on its own.
 */
export async function createScriptedCore(sources: ScriptedSource[]): Promise<{ core: Core; ports: FakePorts; calls: { sourceId: number; method: string; args: unknown[] }[] }> {
  const ports = createFakePorts();
  const byKey = new Map(sources.map((s) => [`pkg.${s.id}`, s]));
  const calls: { sourceId: number; method: string; args: unknown[] }[] = [];
  const runner = {
    call: async (req: { code: string; method: string; args: unknown[] }) => {
      const source = byKey.get(req.code);
      if (!source) throw new Error('unknown package');
      calls.push({ sourceId: source.id, method: req.method, args: req.args });
      return source.script({ method: req.method, args: req.args });
    },
    dispose: () => undefined,
  };
  const core = await createCore(ports, { runner: runner as unknown as CoreOptions['runner'] });
  const { db, files } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://repo.example.invalid/x', 'Repo', SIGNING_KEY]);
  for (const s of sources) {
    await db.exec(
      "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_type,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (?,1,?,1,1,?,'manga',?,'[]','[]',?,1,1)",
      [s.id, `com.example.s${s.id}`, 'c'.repeat(64), s.contentWarning ?? 'safe', SIGNING_KEY],
    );
    await db.exec('INSERT INTO source(id,source_pkg_id,key,name,lang,pinned) VALUES (?,?,?,?,?,?)', [s.id, s.id, s.key, s.name, s.lang, s.pinned ? 1 : 0]);
    // The invoker reads index.js of the package; the scripted runner takes the text as the package's name.
    await files.write(`sources/${SIGNING_KEY}/com.example.s${s.id}/1/index.js`, new TextEncoder().encode(`pkg.${s.id}`));
  }
  return { core, ports, calls };
}

export const titles = (...names: string[]) => ({ items: names.map((n) => ({ key: `/${n.toLowerCase().replace(/\s+/g, '-')}`, title: n })), hasNext: false });
