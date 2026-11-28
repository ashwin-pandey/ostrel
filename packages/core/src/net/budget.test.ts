import { describe, expect, it } from 'vitest';
import { createCallBudget, DEFAULT_BUDGET } from './budget';
import { GatewayError } from './errors';

describe('createCallBudget', () => {
  it('defaults are 40 requests and 50 MB', () => {
    expect(DEFAULT_BUDGET).toEqual({ requests: 40, bytes: 50 * 1024 * 1024 });
  });

  it('the 41st request throws BUDGET_REQUESTS', () => {
    const b = createCallBudget();
    for (let i = 0; i < 40; i++) b.chargeRequest();
    expect(() => b.chargeRequest()).toThrow(GatewayError);
    try {
      b.chargeRequest();
    } catch (e) {
      expect((e as GatewayError).code).toBe('BUDGET_REQUESTS');
    }
  });

  it('bytes over 50 MB throws BUDGET_BYTES, exactly 50 MB is fine', () => {
    const b = createCallBudget();
    b.chargeBytes(50 * 1024 * 1024);
    expect(() => b.chargeBytes(1)).toThrow(expect.objectContaining({ code: 'BUDGET_BYTES' }));
  });

  it('limits are configurable and budgets are independent', () => {
    const a = createCallBudget({ requests: 1, bytes: 10 });
    const b = createCallBudget({ requests: 1, bytes: 10 });
    a.chargeRequest();
    expect(() => a.chargeRequest()).toThrow();
    b.chargeRequest();
  });

  it('negative or fractional byte counts are refused', () => {
    const b = createCallBudget();
    expect(() => b.chargeBytes(-1)).toThrow();
    expect(() => b.chargeBytes(1.5)).toThrow();
  });
});
