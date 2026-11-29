/** A wait that ended because the caller aborted, or because the queue was full and this was the oldest. Named like a browser abort. */
export class JvmGateAbortError extends Error {
  constructor(message = 'the call was cancelled while it waited') {
    super(message);
    this.name = 'AbortError';
  }
}

export type JvmCallKind = 'source' | 'image';

export interface JvmCallGate {
  /**
   * Waits for a place in the JVM. Resolves with the function that gives the place back (safe to call twice). Rejects with an
   * AbortError when `signal` aborts while waiting (the place is never taken) or when the image queue overflowed and this was
   * the oldest waiter.
   */
  acquire(kind: JvmCallKind, opts?: { key?: string | number; signal?: AbortSignal }): Promise<() => void>;
  /** The jar's own limit (`maxCalls` from its `ready`); the gate stays inside it. */
  setCapacity(n: number): void;
  stats(): { running: number; imagesRunning: number; waitingImages: number; waitingSources: number };
}

export type JvmCallGateOptions = {
  /** Calls the jar takes at once (default 4, its default `maxCalls`). */
  capacity?: number;
  /** Image calls at once, at most (default 3); never more than `capacity - 1`, so a source call always has a place. */
  maxImages?: number;
  /** Image calls that may wait; beyond it the oldest is dropped (default 100). */
  maxQueuedImages?: number;
};

type Waiter = { kind: JvmCallKind; key: string | number; seq: number; resolve: (release: () => void) => void; reject: (e: Error) => void; cleanup?: () => void };

/**
 * One gate in front of every call that goes to the on-device JVM. The jar refuses calls beyond its `maxCalls` ("too many calls
 * at once"), and a list of covers is dozens of image calls at the same moment, so the calls wait here instead: source calls
 * (popular, details, chapters, pages) go first and always have a place; image calls are limited, wait in order, take turns between
 * sources, can be cancelled while they wait, and the oldest are dropped if too many pile up.
 */
export function createJvmCallGate(opts: JvmCallGateOptions = {}): JvmCallGate {
  let capacity = Math.max(1, Math.floor(opts.capacity ?? 4));
  const maxImages = Math.max(1, Math.floor(opts.maxImages ?? 3));
  const maxQueuedImages = Math.max(1, Math.floor(opts.maxQueuedImages ?? 100));
  let running = 0;
  let imagesRunning = 0;
  let seq = 0;
  let waitingImages = 0;
  const sourceQueue: Waiter[] = [];
  const imageQueues = new Map<string | number, Waiter[]>();
  const rotation: (string | number)[] = [];
  let next = 0;

  const imageLimit = () => Math.min(maxImages, Math.max(1, capacity - 1));

  function grant(w: Waiter): void {
    w.cleanup?.();
    running++;
    if (w.kind === 'image') imagesRunning++;
    let released = false;
    w.resolve(() => {
      if (released) return;
      released = true;
      running--;
      if (w.kind === 'image') imagesRunning--;
      pump();
    });
  }

  function takeImage(): Waiter | undefined {
    if (rotation.length === 0) return undefined;
    if (next >= rotation.length) next = 0;
    const key = rotation[next] as string | number;
    const queue = imageQueues.get(key) as Waiter[];
    const w = queue.shift() as Waiter;
    waitingImages--;
    if (queue.length === 0) {
      imageQueues.delete(key);
      rotation.splice(next, 1); // the next key slides into this place
    } else next++;
    return w;
  }

  function pump(): void {
    while (running < capacity) {
      const source = sourceQueue.shift();
      if (source) {
        grant(source);
        continue;
      }
      if (imagesRunning < imageLimit() && waitingImages > 0) {
        const image = takeImage();
        if (image) {
          grant(image);
          continue;
        }
      }
      return;
    }
  }

  function removeImage(w: Waiter): boolean {
    const queue = imageQueues.get(w.key);
    const i = queue ? queue.indexOf(w) : -1;
    if (!queue || i < 0) return false;
    queue.splice(i, 1);
    waitingImages--;
    if (queue.length === 0) {
      imageQueues.delete(w.key);
      const at = rotation.indexOf(w.key);
      if (at >= 0) {
        rotation.splice(at, 1);
        if (at < next) next--;
      }
    }
    return true;
  }

  function dropOldestImage(): void {
    let oldest: Waiter | undefined;
    for (const queue of imageQueues.values()) {
      const head = queue[0];
      if (head && (!oldest || head.seq < oldest.seq)) oldest = head;
    }
    if (oldest && removeImage(oldest)) {
      oldest.cleanup?.();
      oldest.reject(new JvmGateAbortError('too many images were waiting; this one was dropped'));
    }
  }

  return {
    acquire(kind, o = {}) {
      return new Promise<() => void>((resolve, reject) => {
        const signal = o.signal;
        if (signal?.aborted) return reject(new JvmGateAbortError());
        const w: Waiter = { kind, key: o.key ?? 0, seq: ++seq, resolve, reject };
        if (signal) {
          const onAbort = () => {
            const removed = kind === 'source' ? (sourceQueue.includes(w) ? (sourceQueue.splice(sourceQueue.indexOf(w), 1), true) : false) : removeImage(w);
            if (removed) reject(new JvmGateAbortError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
          w.cleanup = () => signal.removeEventListener('abort', onAbort);
        }
        if (kind === 'source') sourceQueue.push(w);
        else {
          if (waitingImages >= maxQueuedImages) dropOldestImage();
          let queue = imageQueues.get(w.key);
          if (!queue) {
            queue = [];
            imageQueues.set(w.key, queue);
            rotation.push(w.key);
          }
          queue.push(w);
          waitingImages++;
        }
        pump();
      });
    },
    setCapacity(n) {
      if (!Number.isFinite(n) || n < 1) return;
      capacity = Math.floor(n);
      pump();
    },
    stats: () => ({ running, imagesRunning, waitingImages, waitingSources: sourceQueue.length }),
  };
}
