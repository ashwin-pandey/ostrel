/** Base class of every failure raised by the sandbox or the runner. */
export class SandboxError extends Error {
  /** True when the module or worker that raised it must be discarded. */
  readonly fatal: boolean;
  constructor(message: string, opts: { fatal?: boolean; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'SandboxError';
    this.fatal = opts.fatal ?? false;
  }
}

/** The call used more CPU (or wall-clock, in the runner) than its budget. */
export class SandboxTimeout extends SandboxError {
  constructor(message = 'source call timed out', opts: { fatal?: boolean; cause?: unknown } = {}) {
    super(message, opts);
    this.name = 'SandboxTimeout';
  }
}

/** The call exceeded the memory limit. */
export class SandboxMemory extends SandboxError {
  constructor(message = 'source call ran out of memory', opts: { fatal?: boolean; cause?: unknown } = {}) {
    super(message, opts);
    this.name = 'SandboxMemory';
  }
}
