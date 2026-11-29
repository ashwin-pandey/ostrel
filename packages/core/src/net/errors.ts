export type GatewayErrorCode = 'BAD_URL' | 'PERMISSION' | 'DOMAIN' | 'REDIRECTS' | 'DOWNGRADE' | 'BUDGET_REQUESTS' | 'BUDGET_BYTES' | 'ABORTED' | 'BLOCKED_STRICT';

/** A request that a source made was refused or cut off by the gateway. `code` is stable; messages are for logs. */
export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  constructor(code: GatewayErrorCode, message: string) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
  }
}
