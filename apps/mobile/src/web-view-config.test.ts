import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]*)"/)?.[1] ?? '';
const parts = Object.fromEntries(viewport.split(',').map((p) => p.trim().split('=') as [string, string]));

// The page must render at the device width at 1x and must not be able to end up zoomed in: a focused input under 16px
// or a double tap zooms a web view that allows scaling, and nothing in the app lets the user zoom back out.
describe('the web view viewport', () => {
  it('uses the device width at scale 1 and covers the safe areas', () => {
    expect(parts['width']).toBe('device-width');
    expect(parts['initial-scale']).toBe('1');
    expect(parts['viewport-fit']).toBe('cover');
  });
  it('cannot be scaled up past 1', () => {
    expect(parts['maximum-scale']).toBe('1');
  });
});

describe('the native web view settings', () => {
  const config = readFileSync(resolve(root, 'capacitor.config.ts'), 'utf8');
  it('does not inset or resize the content on its own (the CSS handles the safe areas)', () => {
    expect(config).toMatch(/contentInset:\s*'never'/);
  });
  it('does not allow the web view to scroll the whole page or to be zoomed through an option', () => {
    expect(config).not.toMatch(/scrollEnabled:\s*true/);
    expect(config).not.toMatch(/zoomEnabled|allowsLinkPreview:\s*true/);
  });
});

describe('the SQLite plugin configuration (decision D9)', () => {
  const config = readFileSync(resolve(root, 'capacitor.config.ts'), 'utf8');
  it('turns encryption on and names the Keychain item prefix the native code writes under', () => {
    expect(config).toMatch(/iosIsEncryption:\s*true/);
    expect(config).toMatch(/iosKeychainPrefix:\s*'ostrel'/);
  });
  it('keeps the database in the storage root, where core files port can replace it', () => {
    expect(config).toMatch(/iosDatabaseLocation:\s*'Library\/Application Support\/ostrel\/db'/);
  });
});

