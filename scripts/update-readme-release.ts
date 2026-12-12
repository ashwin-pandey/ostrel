// Keeps the "latest iOS build" line in the README current (the Android release is named by its own tag), like other repositories show their latest version.
//   pnpm tsx scripts/update-readme-release.ts <version> <build> [date]
// Written by scripts/release-ios.sh after it builds the release file; it only edits the text between the two markers.
import { readFileSync, writeFileSync } from 'node:fs';

export type ReleaseInfo = { version: string; build: number; date: string };

const START = '<!-- release:start -->';
const END = '<!-- release:end -->';

export type Platform = 'ios' | 'android';

export function updateReadmeRelease(readme: string, info: ReleaseInfo, platform: Platform = 'ios'): string {
  if (!/^\d+\.\d+\.\d+$/.test(info.version)) throw new Error(`version must be x.y.z, got ${info.version}`);
  if (!Number.isInteger(info.build) || info.build < 1) throw new Error(`build must be a positive whole number, got ${info.build}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(info.date)) throw new Error(`date must be YYYY-MM-DD, got ${info.date}`);
  // Each platform has its own markers: the iOS and Android releases are built and numbered separately.
  const start = platform === 'ios' ? START : '<!-- release-android:start -->';
  const end = platform === 'ios' ? END : '<!-- release-android:end -->';
  const label = platform === 'ios' ? 'iOS' : 'Android';
  const a = readme.indexOf(start);
  const b = readme.indexOf(end);
  if (a < 0 || b < a) throw new Error(`README needs ${start} and ${end}`);
  const block = `${start}\n<p align="center">\n  Latest ${label} build <b>${info.version}</b> (build ${info.build}), ${info.date}\n</p>\n${end}`;
  return readme.slice(0, a) + block + readme.slice(b + end.length);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop() as string)) {
  const [version, build, date, platform] = process.argv.slice(2);
  if (!version || !build) {
    console.error('usage: update-readme-release <x.y.z> <build> [YYYY-MM-DD] [ios|android]');
    process.exit(1);
  }
  const file = new URL('../README.md', import.meta.url);
  writeFileSync(file, updateReadmeRelease(readFileSync(file, 'utf8'), { version, build: Number(build), date: date ?? new Date().toISOString().slice(0, 10) }, platform === 'android' ? 'android' : 'ios'));
  console.log(`README now shows ${version} (build ${build}) for ${platform === 'android' ? 'Android' : 'iOS'}`);
}
