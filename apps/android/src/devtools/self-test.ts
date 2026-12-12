import { runDbPortContract, runFilePortContract, runHttpPortContract, runSecretPortContract, type FixtureOverride, type HttpContractEnv } from '@ostrel/core/testing/contracts';
import type { DbPort, FilePort, HttpPort, SecretPort } from '@ostrel/core';
import type { Runner } from '@ostrel/source-runtime';
import { runSandboxChecks } from './sandbox-checks';
import { createTestRunner, type TestResult } from './test-runner';

export type SelfTestOptions = {
  /** Returns a fresh, empty database for every test. */
  makeDb: () => Promise<DbPort>;
  /** Returns a fresh, empty secret store for every test. Omitted: the secret suite is skipped. */
  makeSecrets?: () => Promise<SecretPort>;
  /** Returns a fresh sandbox runner (the app's own worker factory on device). Omitted: the sandbox checks are skipped. */
  makeRunner?: () => Runner;
  /** Returns a fresh, empty file store for every test. Omitted: the file suite is skipped. */
  makeFiles?: () => Promise<FilePort>;
  /**
   * The network suite. It needs the fixture server on the host (launch argument `-ostrel-fixture`, see adapters/http.ts);
   * omitted when the app was not launched with one.
   */
  http?: { make: (o: { fixture: FixtureOverride }) => Promise<HttpPort>; env: HttpContractEnv };
};

/**
 * Runs the port contract suites for the adapters that exist, on whatever device this is.
 * More suites are added here as the native adapters land (files, secrets, network).
 */
export async function runSelfTest(options: SelfTestOptions): Promise<TestResult[]> {
  const { api, run } = createTestRunner();
  runDbPortContract(options.makeDb, api);
  if (options.makeRunner) runSandboxChecks(options.makeRunner, api);
  if (options.makeSecrets) runSecretPortContract(options.makeSecrets, api);
  if (options.makeFiles) runFilePortContract(options.makeFiles, api);
  if (options.http) runHttpPortContract(options.http.make, api, options.http.env);
  return run();
}

export function summarize(results: TestResult[]): { total: number; passed: number; failed: number; failures: string[] } {
  const failures = results.filter((r) => !r.ok).map((r) => `${r.suite} > ${r.test}: ${r.error ?? 'failed'}`);
  return { total: results.length, passed: results.length - failures.length, failed: failures.length, failures };
}
