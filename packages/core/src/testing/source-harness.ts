// Node-only harness for tests of the source services: a fake network serving the fixture site, a real sandbox runner,
// and a package installed through the real repository and installer code paths. Not exported from fakes.ts.
import { createRequire } from 'node:module';
import type { Runner, RunnerOptions } from '@ostrel/source-runtime';
import { createCore, type CoreOptions } from '../core';
import type { Core } from '../core-api';
import { createFixtureSite, FIXTURE_HOST } from '@ostrel/source-sdk/examples/example-http-source/fixture-site';
import { createFakePorts, type FakePorts } from './fakes';
import { buildPackage, buildRepo, bundleSource, makeKeyPair, serveRepo } from './fixtures';
import { createNodeTestRunner } from './node-runner';

export { FIXTURE_HOST };

const require = createRequire(import.meta.url);
const HTTP_EXAMPLE = require.resolve('@ostrel/source-sdk/examples/example-http-source/index');
export const httpExampleManifest = require('@ostrel/source-sdk/examples/example-http-source/manifest.json') as Record<string, unknown>;

let bundled: Promise<string> | undefined;
/** The compiled network example (ES module, as the sandbox loads packages). Built once per test file. */
export const httpExampleCode = () => (bundled ??= bundleSource(HTTP_EXAMPLE, { format: 'esm' }));

const REPO_BASE = 'https://repo.example.invalid/main/';
const KEYS = makeKeyPair(new Uint8Array(32).fill(9));

export type SourceHarnessOptions = {
  /** `index.js` of the package. Default: the compiled network example. */
  code?: string;
  /** Overrides for the manifest of the example (id, permissions, contentType, ...). */
  manifest?: Record<string, unknown>;
  runner?: RunnerOptions;
  core?: Omit<CoreOptions, 'runner'>;
  /** Pass false to create the core without a runner. */
  withRunner?: boolean;
};

export async function createSourceHarness(opts: SourceHarnessOptions = {}) {
  const ports: FakePorts = createFakePorts();
  const site = createFixtureSite();
  ports.http.route(
    (r) => r.url.host === FIXTURE_HOST,
    async (r) => {
      const res = await site.handle({ method: r.method, pathAndQuery: r.url.pathAndQuery, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v])) });
      return { status: res.status, headers: res.headers, body: res.body };
    },
  );
  const pumps: ReturnType<typeof setInterval>[] = [];
  const runner: Runner | undefined = opts.withRunner === false ? undefined : createNodeTestRunner(opts.runner);
  const core: Core = await createCore(ports, { ...(opts.core ?? {}), ...(runner ? { runner } : {}) });

  const manifest = { ...httpExampleManifest, ...(opts.manifest ?? {}) };
  const pkg = buildPackage({ manifest, code: opts.code ?? (await httpExampleCode()) });
  serveRepo(ports.http, REPO_BASE, buildRepo({ name: 'Harness repo', keys: KEYS, packages: [pkg] }));
  const repo = await core.repos.add(`${REPO_BASE}catalog.json`, { understood: true });
  const installed = await core.sources.install(await core.sources.planInstall(repo.id, manifest['id'] as string), true);
  const [source] = (await core.sources.listSources()).filter((s) => s.pkgRowId === installed.id);

  return {
    ports,
    core,
    runner,
    site,
    repoId: repo.id,
    pkgRowId: installed.id,
    sourceId: (source as { id: number }).id,
    invoke: <T = unknown>(method: Parameters<Core['sources']['invoke']>[1], args: unknown[] = []) => core.sources.invoke<T>((source as { id: number }).id, method, args),
    /** Moves the fake clock on in the background so rate-limit waits resolve in real time. Returns a stop function. */
    pumpClock(): () => void {
      const t = setInterval(() => void ports.clock.advance(1000), 5);
      pumps.push(t);
      return () => clearInterval(t);
    },
    dispose: () => {
      for (const t of pumps) clearInterval(t);
      runner?.dispose();
    },
  };
}

export type SourceHarness = Awaited<ReturnType<typeof createSourceHarness>>;
