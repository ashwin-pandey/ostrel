import { describe, expect, it } from 'vitest';
import { SandboxMemory, SandboxTimeout, type Runner } from '@ostrel/source-runtime';
import { runSelfTest } from './self-test';
import { createFakeDb } from '@ostrel/core/testing';

/** A runner double that answers like a healthy sandbox: bombs and loops are stopped with the typed errors. */
function healthyRunner(): Runner {
  return {
    call: async (request) => {
      if (request.kind === 'jvm') throw new Error('jvm calls are not served here');
      const req = request;
      if (req.code.includes('while (true)')) throw new SandboxTimeout();
      if (/push\(|repeat\(|new Array|ArrayBuffer|s \+ s/.test(req.code)) throw new SandboxMemory();
      if (req.code.includes('key: "a"')) return { items: [{ key: 'a', title: 'A' }], hasNext: false };
      return { items: [], hasNext: false };
    },
    dispose: () => undefined,
  };
}

describe('sandbox checks in the self-test', () => {
  it('pass against a runner that stops loops and bombs with the typed errors and stays usable', async () => {
    const results = await runSelfTest({ makeDb: async () => createFakeDb(), makeRunner: healthyRunner });
    const sandbox = results.filter((r) => r.suite.startsWith('Sandbox on this device'));
    expect(sandbox.length).toBeGreaterThanOrEqual(6);
    expect(sandbox.filter((r) => !r.ok)).toEqual([]);
  });

  it('fail when a memory bomb is not stopped', async () => {
    const leaky: Runner = { call: async () => ({ items: [], hasNext: false }), dispose: () => undefined };
    const results = await runSelfTest({ makeDb: async () => createFakeDb(), makeRunner: () => leaky });
    expect(results.filter((r) => r.suite.startsWith('Sandbox on this device') && !r.ok).length).toBeGreaterThan(0);
  });
});
