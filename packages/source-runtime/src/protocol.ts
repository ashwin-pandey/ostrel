import type { Limits } from './types';

/** Messages from the runner (main thread) to a worker. */
export type ToWorker =
  | { t: 'run'; id: number; code: string; sourceKey?: string; method: string; args: unknown[]; limits?: Partial<Limits>; hostSpec: Record<string, string[]> }
  | { t: 'hostResult'; callId: number; ok: true; value: unknown }
  | { t: 'hostResult'; callId: number; ok: false; name: string; message: string };

/** Messages from a worker to the runner. */
export type FromWorker =
  | { t: 'host'; id: number; callId: number; ns: string; fn: string; args: unknown[] }
  | { t: 'done'; id: number; ok: true; value: unknown }
  | { t: 'done'; id: number; ok: false; kind: 'timeout' | 'memory' | 'error'; message: string; fatal: boolean };
