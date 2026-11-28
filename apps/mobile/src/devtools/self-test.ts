import { runDbPortContract, runFilePortContract, runSecretPortContract } from '@ostrel/core/testing/contracts';
import type { DbPort, FilePort, SecretPort } from '@ostrel/core';
import { createTestRunner, type TestResult } from './test-runner';

export type SelfTestOptions = {
  /** Returns a fresh, empty database for every test. */
  makeDb: () => Promise<DbPort>;
  /** Returns a fresh, empty secret store for every test. Omitted: the secret suite is skipped. */
  makeSecrets?: () => Promise<SecretPort>;
  /** Returns a fresh, empty file store for every test. Omitted: the file suite is skipped. */
  makeFiles?: () => Promise<FilePort>;
};

/**
 * Runs the port contract suites for the adapters that exist, on whatever device this is.
 * More suites are added here as the native adapters land (files, secrets, network).
 */
export async function runSelfTest(options: SelfTestOptions): Promise<TestResult[]> {
  const { api, run } = createTestRunner();
  runDbPortContract(options.makeDb, api);
  if (options.makeSecrets) runSecretPortContract(options.makeSecrets, api);
  if (options.makeFiles) runFilePortContract(options.makeFiles, api);
  return run();
}

export function summarize(results: TestResult[]): { total: number; passed: number; failed: number; failures: string[] } {
  const failures = results.filter((r) => !r.ok).map((r) => `${r.suite} > ${r.test}: ${r.error ?? 'failed'}`);
  return { total: results.length, passed: results.length - failures.length, failed: failures.length, failures };
}
