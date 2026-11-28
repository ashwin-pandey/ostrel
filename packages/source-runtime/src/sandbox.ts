import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  RELEASE_SYNC,
  type CustomizeVariantOptions,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import { SandboxError, SandboxMemory, SandboxTimeout } from './errors';
import { HTML_GUEST_PRELUDE } from './html-prelude';
import { DEFAULT_LIMITS, MAX_RESULT_CHARS, SOURCE_METHODS, type HostApi, type Limits } from './types';

export type WasmMemory = { readonly buffer: { readonly byteLength: number } };

/** Creates the engine on the given bounded memory. The default loader, and the building block for custom ones (`wasmBinary` etc.). */
export function loadQuickJS(memory: WasmMemory, extra: Omit<CustomizeVariantOptions, 'wasmMemory'> = {}): Promise<QuickJSWASMModule> {
  return newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { ...extra, wasmMemory: memory as never }));
}

export interface SandboxOptions {
  /** The sub-source to serve when the default export is a factory function; an object default export ignores it. */
  sourceKey?: string;
  /** Replaces the default engine loader; see `loadQuickJS`. A failure is a fatal SandboxError starting "sandbox unavailable:". */
  loadModule?: (memory: WasmMemory) => Promise<QuickJSWASMModule>;
  /** The package's `index.js`: an ES module whose default export is a Source. */
  code: string;
  limits?: Partial<Limits>;
  host: HostApi;
  /** Aborted when the call ends early (timeout, dispose); passed to host functions. */
  signal?: { aborted: boolean; addEventListener(type: 'abort', listener: () => void): void };
}

// Only the corner of the WebAssembly API used here; this package must not depend on DOM or Node typings.
declare const WebAssembly: { Memory: new (descriptor: { initial: number; maximum: number }) => { readonly buffer: { readonly byteLength: number } } };

const WASM_PAGE = 65536;
const WASM_INITIAL_PAGES = 256; // 16 MB, what the engine starts with
/** Room the engine itself needs on top of the guest heap limit (runtime, stack, allocator overhead). */
const WASM_OVERHEAD_BYTES = 32 * 1024 * 1024;

/**
 * The hard cap on a sandbox's WASM linear memory: the QuickJS heap limit plus 32 MB, page aligned. It is enforced by
 * the allocator (a WebAssembly.Memory with a `maximum`), so growth past it fails inside the engine as an ordinary
 * "out of memory" error. QuickJS's own heap limit and the interrupt handler can both be stepped over by a single
 * native call (measured: a loop of 8 MB ArrayBuffers reached 2 GB under a 64 MB limit), this cannot.
 */
export function wasmMemoryCapBytes(memoryBytes: number): number {
  return Math.ceil((memoryBytes + WASM_OVERHEAD_BYTES) / WASM_PAGE) * WASM_PAGE;
}

export interface Sandbox {
  call(method: string, args: unknown[]): Promise<unknown>;
  /** True once a fatal fault (host RangeError, WASM trap) discarded the WASM module. */
  readonly broken: boolean;
  /** Size of the WASM linear memory of the most recent module. It only ever grows, so after a call it is that call's peak. */
  readonly wasmBytes: number;
  dispose(): void;
}

class FatalFault extends Error {}

const isFatalHostError = (e: unknown): boolean =>
  e instanceof RangeError || (e instanceof Error && (e.name === 'RuntimeError' || /unreachable|memory access out of bounds|call stack size exceeded/i.test(e.message)));

// Stateless contexts: each call gets a fresh runtime and context, so no global survives a call.
// The WASM module itself is initialised lazily (ensure) and reused for sequential calls of one
// sandbox; it is never shared between sandboxes, so concurrent calls never share a module.
export function createSandbox(opts: SandboxOptions): Sandbox {
  const limits: Limits = { ...DEFAULT_LIMITS, ...opts.limits };
  if (limits.stackBytes > 256 * 1024) throw new SandboxError('stackBytes must be 256 KB or lower');

  let mod: QuickJSWASMModule | undefined;
  let broken = false;
  let disposed = false;
  let busy = false;

  let memory: WasmMemory | undefined;
  const ensure = async (): Promise<QuickJSWASMModule> => {
    if (!mod) {
      memory = new WebAssembly.Memory({ initial: WASM_INITIAL_PAGES, maximum: wasmMemoryCapBytes(limits.memoryBytes) / WASM_PAGE });
      try {
        mod = await (opts.loadModule ? opts.loadModule(memory) : loadQuickJS(memory));
      } catch (e) {
        throw new SandboxError(`sandbox unavailable: ${e instanceof Error ? e.message : String(e)}`, { fatal: true, cause: e });
      }
    }
    return mod;
  };

  const discard = () => {
    broken = true;
    mod = undefined;
  };

  async function run(method: string, args: unknown[]): Promise<unknown> {
    const quickjs = await ensure();
    const rt = quickjs.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes);
    rt.setMaxStackSize(limits.stackBytes);

    // The QuickJS heap limit undercounts incrementally allocated arrays in this build (measured: 1.2 GB used
    // under a 16 MB limit), so the interrupt handler also watches how far the WASM heap has grown.
    const wasmHeap = () => (quickjs as unknown as { module: { HEAPU8: { byteLength: number } } }).module.HEAPU8.byteLength;
    const heapBase = wasmHeap();
    const heapGrowth = () => wasmHeap() - heapBase;
    const atHardCap = () => (memory?.buffer.byteLength ?? 0) >= wasmMemoryCapBytes(limits.memoryBytes) - WASM_PAGE * 16;
    let cpuUsed = 0;
    let segmentStart = 0;
    let interruptedFor: 'timeout' | 'memory' | undefined;
    rt.setInterruptHandler(() => {
      if (heapGrowth() > limits.memoryBytes * 2) {
        interruptedFor = 'memory';
        return true;
      }
      if (cpuUsed + (Date.now() - segmentStart) > limits.cpuMs) {
        interruptedFor = 'timeout';
        return true;
      }
      return false;
    });
    // Time only the stretches in which guest code runs.
    const guest = <T>(fn: () => T): T => {
      segmentStart = Date.now();
      try {
        return fn();
      } finally {
        cpuUsed += Date.now() - segmentStart;
        segmentStart = Date.now();
      }
    };

    const ctx = rt.newContext();
    /** Frees the runtime after a successful call. */
    const release = () => {
      try {
        for (const p of pending) if (p.alive) p.dispose();
        ctx.dispose();
        rt.dispose();
      } catch (e) {
        // Freeing a runtime that moved a multi-megabyte value can trip a QuickJS assertion that aborts the WASM module
        // (security review S1-04). The call's result is already in hand, so the call succeeds; only the module is
        // dropped and a fresh one starts on the next call. Anything that is not such an abort still surfaces.
        if (!isFatalHostError(e)) throw e;
        mod = undefined;
      }
    };

    const pending: QuickJSDeferredPromise[] = [];
    let fatalErr: unknown;
    let ended = false;
    let clean = false;
    try {
      installHost(ctx, opts.host, guest, rt, pending, opts.signal, (e) => (fatalErr ??= e), () => ended);

      const mod = guest(() => ctx.evalCode(opts.code, 'index.js', { type: 'module' }));
      const exports = unwrap(ctx, mod, () => interruptedFor, () => heapGrowth() >= limits.memoryBytes, atHardCap);
      const def = ctx.getProp(exports, 'default');
      exports.dispose();
      ctx.setProp(ctx.global, '__src', def);
      def.dispose();

      const keyH = ctx.newString(opts.sourceKey ?? '');
      ctx.setProp(ctx.global, '__k', keyH);
      keyH.dispose();
      const methodH = ctx.newString(method);
      const argsH = ctx.newString(JSON.stringify(args));
      ctx.setProp(ctx.global, '__m', methodH);
      ctx.setProp(ctx.global, '__a', argsH);
      methodH.dispose();
      argsH.dispose();

      const promiseH = unwrap(
        ctx,
        guest(() =>
          ctx.evalCode(
            `(async () => {
              const src = typeof __src === 'function' ? __src(__k) : __src;
              if (src === null || typeof src !== 'object') throw new Error('the package did not export a source');
              const fn = src[__m];
              if (typeof fn !== 'function') throw new Error('source has no method ' + __m);
              const r = await fn.apply(src, JSON.parse(__a));
              const s = r === undefined ? 'null' : JSON.stringify(r);
              if (s.length > ${MAX_RESULT_CHARS}) throw new Error('result too large');
              return s;
            })()`,
            'call.js',
          ),
        ),
        () => interruptedFor,
        () => heapGrowth() >= limits.memoryBytes,
        atHardCap,
      );

      const settled = ctx.resolvePromise(promiseH);
      promiseH.dispose();
      runJobs(guest, rt);
      const result = await settled;
      if (fatalErr !== undefined) throw new FatalFault(fatalErr instanceof Error ? fatalErr.message : String(fatalErr));
      const valueH = unwrap(ctx, result, () => interruptedFor, () => heapGrowth() >= limits.memoryBytes, atHardCap);
      const json = ctx.getString(valueH);
      valueH.dispose();
      // Let queued jobs finish so the runtime can be freed without leaked objects.
      for (let i = 0; i < 100 && runJobs(guest, rt) > 0; i++) {
        /* drain */
      }
      clean = true;
      return JSON.parse(json) as unknown;
    } finally {
      ended = true;
      if (clean) {
        release();
      } else {
        // After any failure the runtime may still hold live objects, and freeing it would trip a
        // QuickJS assertion that aborts the whole WASM module. Drop the module instead (it is
        // garbage collected) and initialise a new one on the next call.
        mod = undefined;
      }
    }
  }

  return {
    get broken() {
      return broken;
    },
    get wasmBytes() {
      return memory?.buffer.byteLength ?? 0;
    },
    async call(method, args) {
      if (disposed) throw new SandboxError('sandbox is disposed');
      if (broken) throw new SandboxError('sandbox was discarded after a fatal fault', { fatal: true });
      if (busy) throw new SandboxError('sandbox is busy: one concurrent call per sandbox');
      if (!(SOURCE_METHODS as readonly string[]).includes(method)) throw new SandboxError(`not a source method: ${method}`);
      busy = true;
      try {
        return await run(method, args);
      } catch (e) {
        if (e instanceof SandboxError) throw e;
        if (e instanceof FatalFault || isFatalHostError(e)) {
          discard();
          throw new SandboxError(`fatal fault in the sandbox: ${e instanceof Error ? e.message : String(e)}`, { fatal: true, cause: e });
        }
        throw new SandboxError(e instanceof Error ? e.message : String(e), { cause: e });
      } finally {
        busy = false;
      }
    },
    dispose() {
      disposed = true;
      mod = undefined;
    },
  };
}

/** Runs queued promise jobs; returns how many ran. A job that throws is counted as zero (the error is dropped). */
function runJobs(guest: <T>(fn: () => T) => T, rt: QuickJSRuntime): number {
  const r = guest(() => rt.executePendingJobs());
  if (r.error) {
    r.error.dispose();
    return 0;
  }
  return r.value;
}

type Result = { value: QuickJSHandle; error?: undefined } | { error: QuickJSHandle; value?: undefined };

/** Returns the value handle, or throws the guest error mapped to the right class. */
function unwrap(
  ctx: QuickJSContext,
  result: Result,
  interrupted: () => 'timeout' | 'memory' | undefined,
  heapIsFull: () => boolean,
  atHardCap: () => boolean,
): QuickJSHandle {
  if (result.error === undefined) return result.value;
  const err = ctx.dump(result.error) as { name?: string; message?: string } | string;
  result.error.dispose();
  const message = typeof err === 'string' ? err : `${err?.name ?? 'Error'}: ${err?.message ?? ''}`;
  const why = interrupted();
  if (why === 'memory' || /out of memory|string too long/i.test(message)) throw new SandboxMemory();
  if (why === 'timeout' || /interrupted/i.test(message)) {
    // A heap that fills slowly makes the allocator thrash, so the CPU budget can run out first.
    if (heapIsFull()) throw new SandboxMemory();
    throw new SandboxTimeout('source call exceeded its CPU budget');
  }
  // When the allocator itself is exhausted even building the error object can fail, leaving a blank message.
  if (atHardCap()) throw new SandboxMemory();
  throw new SandboxError(typeof err === 'string' ? err : (err?.message ?? message));
}

/** Exposes `{ ns: { fn(...) -> Promise } }` as globals; arguments and results cross as JSON. */
function installHost(
  ctx: QuickJSContext,
  host: HostApi,
  guest: <T>(fn: () => T) => T,
  rt: QuickJSRuntime,
  pending: QuickJSDeferredPromise[],
  signal: SandboxOptions['signal'],
  onFatal: (e: unknown) => void,
  isEnded: () => boolean,
): void {
  const abort = signal ?? { aborted: false, addEventListener: () => undefined };
  const rawNames: string[] = [];
  let prelude = '';
  for (const [ns, fns] of Object.entries(host)) {
    prelude += `globalThis[${JSON.stringify(ns)}] = {};\n`;
    for (const [fn, impl] of Object.entries(fns)) {
      const raw = `__h${rawNames.length}`;
      rawNames.push(raw);
      const rawFn = ctx.newFunction(raw, (argsH) => {
        const deferred = ctx.newPromise();
        pending.push(deferred);
        const settle = (finish: () => void) => {
          if (isEnded() || !deferred.alive) return;
          finish();
          runJobs(guest, rt);
        };
        (async () => impl({ signal: abort }, ...(JSON.parse(ctx.getString(argsH)) as unknown[])))().then(
          (v) => settle(() => deferred.resolve(ctx.newString(JSON.stringify(v === undefined ? null : v)))),
          (e: unknown) => {
            if (isFatalHostError(e)) onFatal(e);
            settle(() => deferred.reject(ctx.newString(e instanceof Error ? e.message : String(e))));
          },
        );
        return deferred.handle;
      });
      ctx.setProp(ctx.global, raw, rawFn);
      rawFn.dispose();
      prelude +=
        `globalThis[${JSON.stringify(ns)}][${JSON.stringify(fn)}] = ((raw) => (...a) => raw(JSON.stringify(a))` +
        `.then(JSON.parse, (m) => { throw new Error(typeof m === 'string' ? m : 'host error'); }))(globalThis.${raw});\n`;
    }
  }
  if (prelude) {
    prelude += rawNames.map((n) => `delete globalThis.${n};`).join('\n');
    const r = guest(() => ctx.evalCode(prelude, 'host.js'));
    if (r.error) {
      const detail = JSON.stringify(ctx.dump(r.error));
      r.error.dispose();
      throw new SandboxError(`failed to install host api: ${detail}`);
    }
    r.value.dispose();
  }
  if (host['html']?.['parse']) {
    const wrapped = guest(() => ctx.evalCode(HTML_GUEST_PRELUDE, 'html.js'));
    if (wrapped.error) {
      const detail = JSON.stringify(ctx.dump(wrapped.error));
      wrapped.error.dispose();
      throw new SandboxError(`failed to install the html api: ${detail}`);
    }
    wrapped.value.dispose();
  }
}
