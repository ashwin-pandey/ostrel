import { describe, expect, it } from 'vitest';
import config from '../capacitor.config';

describe('capacitor config', () => {
  it('names the app Ostrel and serves the built web assets from dist', () => {
    expect(config.appName).toBe('Ostrel');
    expect(config.webDir).toBe('dist');
  });
  it('uses a reverse-domain bundle identifier', () => {
    expect(config.appId).toMatch(/^[a-z][a-z0-9]*(\.[a-z0-9]+){2,}$/);
  });
  it('does not point the web view at any server', () => {
    expect(config.server).toBeUndefined();
  });
});
