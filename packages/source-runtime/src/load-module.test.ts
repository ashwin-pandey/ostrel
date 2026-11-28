import { describe, expect, it } from 'vitest';
import type { FromWorker, ToWorker } from './protocol';
import { createSandbox, loadQuickJS } from './sandbox';
import { serveWorker } from './worker';

const src = `export default { async getPopular() { return 'ok'; } };`;

/** An in-process worker port: lets a test play the runner without a thread. */
function inProcessWorker(opts: Parameters<typeof serveWorker>[1]) {
  const sent: FromWorker[] = [];
  let receive: (m: unknown) => void = () => undefined;
  serveWorker({ postMessage: (m) => sent.push(m as FromWorker), onMessage: (cb) => (receive = cb) }, opts);
  const run = async (over: Partial<Extract<ToWorker, { t: 'run' }>> = {}) => {
    const before = sent.length;
    receive({ t: 'run', id: 1, code: src, method: 'getPopular', args: [1], hostSpec: {}, ...over } satisfies ToWorker);
    for (let i = 0; i < 400 && !sent.slice(before).some((m) => m.t === 'done'); i++) await new Promise((r) => setTimeout(r, 10));
    return sent.slice(before);
  };
  return { run, sent, post: (m: ToWorker) => receive(m) };
}

describe('loadModule', () => {
  it('is used instead of the default loader and receives the bounded memory', async () => {
    let received: { buffer: { byteLength: number } } | undefined;
    const sb = createSandbox({
      code: src,
      host: {},
      loadModule: async (memory) => {
        received = memory;
        return loadQuickJS(memory);
      },
    });
    expect(await sb.call('getPopular', [1])).toBe('ok');
    expect(received?.buffer.byteLength).toBeGreaterThan(0);
    expect(sb.wasmBytes).toBe(received?.buffer.byteLength);
    sb.dispose();
  });

  it('its failure is a fatal SandboxError whose message starts "sandbox unavailable:"', async () => {
    const sb = createSandbox({
      code: src,
      host: {},
      loadModule: async () => {
        throw new Error('wasm fetch blocked');
      },
    });
    const err = (await sb.call('getPopular', [1]).catch((e: unknown) => e)) as Error & { fatal?: boolean };
    expect(err.name).toBe('SandboxError');
    expect(err.message.startsWith('sandbox unavailable:')).toBe(true);
    expect(err.message).toContain('wasm fetch blocked');
    expect(err.fatal).toBe(true);
    sb.dispose();
  });

  it('serveWorker reports it to the runner as a fatal error', async () => {
    const { run } = inProcessWorker({
      loadModule: async () => {
        throw new Error('no wasm here');
      },
    });
    const done = (await run()).find((m) => m.t === 'done');
    expect(done).toMatchObject({ ok: false, fatal: true });
    expect((done as { message: string }).message.startsWith('sandbox unavailable:')).toBe(true);
  });

  it('serveWorker passes the loader to every sandbox it creates', async () => {
    let loads = 0;
    const { run } = inProcessWorker({
      loadModule: async (memory) => {
        loads++;
        return loadQuickJS(memory);
      },
    });
    expect((await run()).find((m) => m.t === 'done')).toMatchObject({ ok: true, value: 'ok' });
    expect((await run({ id: 2 })).find((m) => m.t === 'done')).toMatchObject({ ok: true });
    expect(loads).toBe(2);
  });
});

describe('localHost', () => {
  it('functions are callable from the source and are not proxied to the main thread', async () => {
    const { run } = inProcessWorker({ localHost: () => ({ local: { ping: (_ctx, who: string) => `pong ${who}` } }) });
    const out = await run({ code: `export default { async getPopular() { return await local.ping('me'); } };` });
    expect(out.filter((m) => m.t === 'host')).toEqual([]);
    expect(out.find((m) => m.t === 'done')).toMatchObject({ ok: true, value: 'pong me' });
  });

  it('merges with the proxied namespaces of the same call', async () => {
    const { run, sent, post } = inProcessWorker({ localHost: () => ({ local: { ping: () => 'pong' } }) });
    const finished = run({ hostSpec: { remote: ['echo'] }, code: `export default { async getPopular() { return [await local.ping(), await remote.echo(1)]; } };` });
    for (let i = 0; i < 100 && !sent.some((m) => m.t === 'host'); i++) await new Promise((r) => setTimeout(r, 10));
    const hostMsg = sent.find((m) => m.t === 'host') as Extract<FromWorker, { t: 'host' }>;
    expect(hostMsg).toMatchObject({ ns: 'remote', fn: 'echo', args: [1] });
    post({ t: 'hostResult', callId: hostMsg.callId, ok: true, value: 'echoed' });
    const done = (await finished).find((m) => m.t === 'done');
    expect(done).toMatchObject({ ok: true, value: ['pong', 'echoed'] });
    expect(sent.filter((m) => m.t === 'host').length).toBe(1);
  });

  it('is created fresh for every call', async () => {
    let made = 0;
    const { run } = inProcessWorker({
      localHost: () => {
        made++;
        return { local: { n: () => made } };
      },
    });
    const code = `export default { async getPopular() { return await local.n(); } };`;
    expect((await run({ code })).find((m) => m.t === 'done')).toMatchObject({ value: 1 });
    expect((await run({ code, id: 2 })).find((m) => m.t === 'done')).toMatchObject({ value: 2 });
  });
});
