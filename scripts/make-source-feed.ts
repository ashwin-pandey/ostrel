// Builds the "source" file a sideloading tool (SideStore, AltStore and similar) reads, so people can add Ostrel with one
// link and get new versions. The addresses are built from the repository name at release time, so nothing is committed.
//   pnpm tsx scripts/make-source-feed.ts <owner/name> <ipa> <out.json> [release notes]
// The file follows the classic source layout those tools read. It is checked by tests here, not against a tool.
import { readFileSync, statSync, writeFileSync } from 'node:fs';

export type FeedInput = { repo: string; version: string; build: number; date: string; sizeBytes: number; bundleId: string; notes: string };

const HOST = 'github.com';

export function buildSourceFeed(i: FeedInput) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(i.repo)) throw new Error(`repo must be owner/name, got ${i.repo}`);
  if (!/^\d+\.\d+\.\d+$/.test(i.version)) throw new Error(`version must be x.y.z, got ${i.version}`);
  if (!Number.isInteger(i.build) || i.build < 1) throw new Error('build must be a positive whole number');
  if (!Number.isInteger(i.sizeBytes) || i.sizeBytes < 1) throw new Error('size must be a positive whole number of bytes');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date)) throw new Error(`date must be YYYY-MM-DD, got ${i.date}`);
  const base = `https://${HOST}/${i.repo}/releases`;
  return {
    name: 'Ostrel',
    identifier: `${i.bundleId}.source`,
    sourceURL: `${base}/latest/download/source.json`,
    apps: [
      {
        name: 'Ostrel',
        bundleIdentifier: i.bundleId,
        developerName: 'Ostrel',
        subtitle: 'A manga and comic reader that lives on your phone.',
        localizedDescription:
          'Ostrel keeps your library on your device. It includes no sources: you add a repository of your own. This build runs sandboxed packages only.',
        version: i.version,
        versionDate: i.date,
        versionDescription: `Version ${i.version}, build ${i.build}. ${i.notes}`.trim(),
        downloadURL: `${base}/download/v${i.version}/Ostrel-${i.version}-unsigned.ipa`,
        size: i.sizeBytes,
      },
    ],
    news: [],
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop() as string)) {
  const [repo, ipa, out, ...notes] = process.argv.slice(2);
  if (!repo || !ipa || !out) {
    console.error('usage: make-source-feed <owner/name> <ipa> <out.json> [release notes]');
    process.exit(1);
  }
  const root = new URL('..', import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };
  const build = Number(process.env['OSTREL_BUILD'] ?? 0);
  const bundleId = (readFileSync(new URL('apps/mobile/capacitor.config.ts', root), 'utf8').match(/appId:\s*'([^']+)'/) ?? [])[1];
  if (!bundleId) throw new Error('no appId in capacitor.config.ts');
  const feed = buildSourceFeed({ repo, version: pkg.version, build, date: new Date().toISOString().slice(0, 10), sizeBytes: statSync(ipa).size, bundleId, notes: notes.join(' ') });
  writeFileSync(out, `${JSON.stringify(feed, null, 2)}\n`);
  console.log(`wrote ${out} for ${pkg.version} (build ${build})`);
}
