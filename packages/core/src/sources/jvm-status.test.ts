import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';

describe('sources.jvmStatus', () => {
  it('reports what the JVM port reports', async () => {
    const ports = createFakePorts();
    const jvm = createFakeJvm('running');
    jvm.running = { heapLimitMb: 256, launchId: 'L1' };
    ports.jvm = jvm;
    const core = await createCore(ports);
    expect(await core.sources.jvmStatus()).toEqual({ state: 'running', heapLimitMb: 256, launchId: 'L1' });
  });

  it('says unavailable, with a plain reason, on a platform without a JVM port', async () => {
    const core = await createCore(createFakePorts());
    expect(await core.sources.jvmStatus()).toMatchObject({ state: 'unavailable', detail: expect.stringMatching(/cannot run Android extensions/i) });
  });
});
