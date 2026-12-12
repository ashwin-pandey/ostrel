// Keeps the "latest iOS build" line in the README current (the Android release is named by its own tag), like other repositories show their latest version.
//   pnpm tsx scripts/update-readme-release.ts <version> <build> [date]
// Written by scripts/release-ios.sh after it builds the release file; it only edits the text between the two markers.
import { readFileSync, writeFileSync } from 'node:fs';

export type ReleaseInfo = { version: string; build: number; date: string };

const START = '<!-- release:start -->';
const END = '<!-- release:end -->';

export function updateReadmeRelease(readme: string, info: ReleaseInfo): string {
  if (!/^\d+\.\d+\.\d+$/.test(info.version)) throw new Error(`version must be x.y.z, got ${info.version}`);
  if (!Number.isInteger(info.build) || info.build < 1) throw new Error(`build must be a positive whole number, got ${info.build}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(info.date)) throw new Error(`date must be YYYY-MM-DD, got ${info.date}`);
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a < 0 || b < a) throw new Error(`README needs ${START} and ${END}`);
  const block = `${START}\n<p align="center">\n  Latest iOS build <b>${info.version}</b> (build ${info.build}), ${info.date}\n</p>\n${END}`;
  return readme.slice(0, a) + block + readme.slice(b + END.length);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop() as string)) {
  const [version, build, date] = process.argv.slice(2);
  if (!version || !build) {
    console.error('usage: update-readme-release <x.y.z> <build> [YYYY-MM-DD]');
    process.exit(1);
  }
  const file = new URL('../README.md', import.meta.url);
  writeFileSync(file, updateReadmeRelease(readFileSync(file, 'utf8'), { version, build: Number(build), date: date ?? new Date().toISOString().slice(0, 10) }));
  console.log(`README now shows ${version} (build ${build})`);
}
