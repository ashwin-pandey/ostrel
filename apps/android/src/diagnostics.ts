import { CORE_API_SURFACE, type Core, type FilePort } from '@ostrel/core';

export const LOG_PATH = 'diagnostics/errors.log';
const MAX_LINES = 200;

export type ErrorLog = { record(call: string, error: unknown): Promise<void> };

/** An on-device log of failed core calls: the call, the error name and message, never an address. Newest 200 lines. */
export function createErrorLog(files: FilePort, now: () => Date = () => new Date()): ErrorLog {
  let chain: Promise<void> = Promise.resolve();
  return {
    record(call, error) {
      const name = error instanceof Error ? error.name : typeof error;
      const message = (error instanceof Error ? error.message : String(error)).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address removed]').replace(/\s+/g, ' ');
      const line = `${now().toISOString()} ${call} ${name}: ${message}\n`;
      // one write at a time, so lines from overlapping failures do not overwrite each other
      chain = chain.then(async () => {
        try {
          await files.mkdir('diagnostics');
          const old = (await files.stat(LOG_PATH)) ? new TextDecoder().decode(await files.read(LOG_PATH)) : '';
          const lines = (old + line).split('\n').filter(Boolean).slice(-MAX_LINES);
          await files.write(LOG_PATH, new TextEncoder().encode(`${lines.join('\n')}\n`));
        } catch {
          // the log must never break the app
        }
      });
      return chain;
    },
  };
}

/** Wraps every Core method so a rejected promise is logged, then rethrown unchanged. */
export function instrumentCore(core: Core, log: ErrorLog): Core {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [ns, methods] of Object.entries(CORE_API_SURFACE)) {
    const target = (core as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[ns]!;
    out[ns] = {};
    for (const m of methods) {
      out[ns]![m] = (...args: unknown[]) => {
        const result = target[m]!(...args);
        if (result instanceof Promise) {
          return result.catch(async (e: unknown) => {
            await log.record(`${ns}.${m}`, e);
            throw e;
          });
        }
        return result;
      };
    }
  }
  return out as unknown as Core;
}
