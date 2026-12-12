import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SecretPort } from '@ostrel/core';
import { createIosDb } from '../adapters/db';
import { createRunner } from '@ostrel/source-runtime';
import { createIosSecrets } from '../adapters/secrets';
import { createWorkerFactory } from '../worker/worker-factory';
import { Device } from '../adapters/device';
import { createIosFiles } from '../adapters/files';
import { createIosHttp, parseFixtureArgument } from '../adapters/http';
import { runSelfTest, summarize } from './self-test';
import type { TestResult } from './test-runner';

// Built only in the Vite "selftest" mode (see main.tsx): it never ships in a normal build.
// The result file is what scripts/ios-selftest.sh copies off the device with devicectl.
const RESULT_DIR = 'Application Support/ostrel/selftest';
const RESULT_PATH = `${RESULT_DIR}/result.json`;

function namespaced(inner: SecretPort, prefix: string, used: string[]): SecretPort {
  return {
    get: (k) => inner.get(prefix + k),
    set: (k, v) => {
      used.push(prefix + k);
      return inner.set(prefix + k, v);
    },
    delete: (k) => inner.delete(prefix + k),
  };
}

async function execute(): Promise<TestResult[]> {
  await Filesystem.deleteFile({ path: RESULT_PATH, directory: Directory.Library }).catch(() => undefined);
  const runId = Date.now();
  const names: string[] = [];
  const secrets = createIosSecrets();
  const secretKeys: string[] = [];
  const fileDirs: string[] = [];
  // The network suite runs only when launched with `-ostrel-fixture <hostname>=<ip>:<port>` (the native plugin reads
  // the same argument; see scripts/ios-selftest.sh).
  const fixture = parseFixtureArgument((await Device.launchArgs().catch(() => ({ args: [] as string[] }))).args);
  const results = await runSelfTest({
    makeDb: () => {
      const name = `selftest-${runId}-${names.length}`;
      names.push(name);
      return createIosDb({ name });
    },
    // The app's own Web Worker sandbox, the same factory the app uses.
    makeRunner: () => createRunner(createWorkerFactory(), { maxWorkers: 2 }),
    // Real Keychain, one key namespace per test so tests cannot see each other's values; cleaned up below.
    makeSecrets: async () => namespaced(secrets, `selftest-${runId}-${secretKeys.length}-`, secretKeys),
    // Real Filesystem and Device plugin, one folder per test below the self-test directory; removed below.
    http: fixture ? { make: async () => createIosHttp(), env: { fixtureHostname: fixture.hostname, fixtureIp: fixture.ip, fixturePort: fixture.port } } : undefined,
    makeFiles: async () => {
      const subdir = `selftest/files-${runId}-${fileDirs.length}`;
      fileDirs.push(subdir);
      return createIosFiles({ subdir });
    },
  });
  for (const key of secretKeys) await secrets.delete(key).catch(() => undefined);
  for (const dir of fileDirs) await Filesystem.rmdir({ path: `Application Support/ostrel/${dir}`, directory: Directory.Library, recursive: true }).catch(() => undefined);
  for (const database of names) {
    await CapacitorSQLite.closeConnection({ database, readonly: false }).catch(() => undefined);
    await CapacitorSQLite.deleteDatabase({ database, readonly: false }).catch(() => undefined);
  }
  return results;
}

function SelfTestScreen() {
  const [results, setResults] = useState<TestResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    execute()
      .then(async (r) => {
        setResults(r);
        await Filesystem.writeFile({
          path: RESULT_PATH,
          directory: Directory.Library,
          data: JSON.stringify({ finishedAt: new Date().toISOString(), summary: summarize(r), results: r }, null, 2),
          encoding: 'utf8' as never,
          recursive: true,
        });
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const s = results ? summarize(results) : null;
  return (
    <main style={{ padding: '56px 16px', fontFamily: 'system-ui', fontSize: 14 }}>
      <h1 style={{ fontSize: 20 }}>Ostrel self-test</h1>
      {!results && !error && <p>Running the adapter contract suites…</p>}
      {error && <p style={{ color: '#B23F1E' }}>Could not run: {error}</p>}
      {s && (
        <>
          <p style={{ fontWeight: 700, color: s.failed === 0 ? '#1E8537' : '#B23F1E' }}>
            {s.passed} of {s.total} passed{s.failed > 0 ? `, ${s.failed} failed` : ''}
          </p>
          <ul style={{ paddingLeft: 18 }}>
            {s.failures.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

export function mountSelfTest(root: HTMLElement): void {
  createRoot(root).render(<SelfTestScreen />);
}
