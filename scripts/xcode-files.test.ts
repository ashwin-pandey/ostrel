import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../apps/mobile/ios/', import.meta.url);
const project = readFileSync(new URL('App/App.xcodeproj/project.pbxproj', root), 'utf8');

/** A Swift file that is not in the Xcode project builds fine in the package tests and breaks the app build. */
describe('the Xcode project lists every Swift file the app compiles', () => {
  it('has every file of the NetCore package (the app target compiles these files itself)', () => {
    const files = readdirSync(new URL('NetCore/Sources/NetCore/', root)).filter((f) => f.endsWith('.swift'));
    expect(files.length).toBeGreaterThan(5);
    const missing = files.filter((f) => !project.includes(`path = ../NetCore/Sources/NetCore/${f};`));
    expect(missing).toEqual([]);
  });

  it('has every Swift file in the App folder', () => {
    const files = readdirSync(new URL('App/App/', root)).filter((f) => f.endsWith('.swift'));
    const missing = files.filter((f) => !project.includes(`path = ${f};`));
    expect(missing).toEqual([]);
  });
});
