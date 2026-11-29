// Sets the app version everywhere it lives, so they cannot drift:
//   pnpm tsx scripts/set-version.ts 0.3.0 "short summary of the release"
// The root package.json is the single source (the web build and scripts/ios-install.sh read it); the mobile package
// mirrors it. Adds a CHANGELOG.md heading for the version; fill in the bullets under it before committing.
import { readFileSync, writeFileSync } from 'node:fs';

const [version, summary] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: set-version <x.y.z> "summary"');
  process.exit(1);
}
const root = new URL('..', import.meta.url);
for (const path of ['package.json', 'apps/mobile/package.json']) {
  const file = new URL(path, root);
  const json = JSON.parse(readFileSync(file, 'utf8')) as { version: string };
  json.version = version;
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}
const changelog = new URL('CHANGELOG.md', root);
const text = readFileSync(changelog, 'utf8');
if (text.includes(`## ${version} `)) {
  console.error(`CHANGELOG.md already has ${version}`);
  process.exit(1);
}
const date = new Date().toISOString().slice(0, 10);
const at = text.indexOf('\n## ');
writeFileSync(changelog, `${text.slice(0, at + 1)}\n## ${version} (${date})${summary ? ` - ${summary}` : ''}\n\n- \n${text.slice(at)}`);
console.log(`version is now ${version}; edit CHANGELOG.md, then commit`);
