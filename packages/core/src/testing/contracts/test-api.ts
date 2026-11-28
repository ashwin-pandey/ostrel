/**
 * The minimal test surface contract suites are written against. Vitest passes its own `describe`/`it`/`expect`;
 * the device passes a small runner (amendments F). Keep this file free of Node and test-framework imports.
 */
export type TestApi = {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void> | void): void;
  expect(actual: unknown): {
    toBe(x: unknown): void;
    toEqual(x: unknown): void;
    toBeNull(): void;
    toBeGreaterThan(n: number): void;
    rejects: { toThrow(ctor?: new (...a: never[]) => Error): Promise<void> };
  };
};
