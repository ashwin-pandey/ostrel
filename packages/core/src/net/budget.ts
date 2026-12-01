import { GatewayError } from './errors';
import { DEFAULT_BUDGET, JVM_BUDGET } from './limits';

export { DEFAULT_BUDGET, JVM_BUDGET };

export type CallBudget = { chargeRequest(): void; chargeBytes(n: number): void };

/** A budget that never throws, for core's own transfers (downloads). Sources never get one. */
export function unlimitedBudget(): CallBudget {
  return { chargeRequest() {}, chargeBytes() {} };
}

/** Counts what one source call has used; throws `GatewayError('BUDGET_*')` the moment a limit is crossed. */
export function createCallBudget(limits: { requests: number; bytes: number } = DEFAULT_BUDGET): CallBudget {
  let requests = 0;
  let bytes = 0;
  return {
    chargeRequest() {
      if (++requests > limits.requests) throw new GatewayError('BUDGET_REQUESTS', `more than ${limits.requests} requests in one call`);
    },
    chargeBytes(n: number) {
      if (!Number.isInteger(n) || n < 0) throw new RangeError('byte count must be a non-negative integer');
      bytes += n;
      if (bytes > limits.bytes) throw new GatewayError('BUDGET_BYTES', `more than ${limits.bytes} response bytes in one call`);
    },
  };
}
