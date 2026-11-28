import type { Ports } from '../ports';
import { createFakeClock, type FakeClock } from './fake-clock';
import { createFakeDb } from './fake-db';
import { createFakeFiles, type FakeFilesOptions } from './fake-files';
import { createFakeHttp, type FakeHttp } from './fake-http';
import { createFakeSecrets } from './fake-secrets';

export type FakePorts = Ports & { http: FakeHttp; clock: FakeClock };

export type FakePortsOptions = { clock?: FakeClock; files?: FakeFilesOptions };

/** A complete set of in-memory ports for tests. The database opens lazily, so this is synchronous. */
export function createFakePorts(options: FakePortsOptions = {}): FakePorts {
  const clock = options.clock ?? createFakeClock();
  return {
    http: createFakeHttp(),
    db: createFakeDb(),
    files: createFakeFiles({ now: () => clock.now().getTime(), ...options.files }),
    secrets: createFakeSecrets(),
    clock,
  };
}

export { createFakeClock, createFakeDb, createFakeFiles, createFakeHttp, createFakeSecrets };
export type { FakeClock, FakeHttp };
