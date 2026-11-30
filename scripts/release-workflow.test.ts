import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const wf = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

// This workflow builds a file other people install, with a token that can write to the repository.
describe('release workflow', () => {
  it('runs only for version tags, never for pull requests or forks', () => {
    expect(wf).toMatch(/on:\s*\n\s*push:\s*\n\s*tags:\s*\n\s*- 'v\*'/);
    expect(wf).not.toContain('pull_request');
    expect(wf).not.toContain('workflow_run');
  });
  it('is read-only except for the one job that creates the release', () => {
    expect(wf).toMatch(/^permissions:\s*\n\s*contents: read/m);
    expect(wf.match(/contents: write/g)?.length).toBe(1);
  });
  it('checks the tag against package.json and builds with full history for the build number', () => {
    expect(wf).toContain('fetch-depth: 0');
    expect(wf).toMatch(/GITHUB_REF_NAME/);
    expect(wf).toContain('does not match package.json');
  });
  it('builds through the release script and creates a DRAFT, never a published release', () => {
    expect(wf).toContain('scripts/release-ios.sh');
    expect(wf).toContain('--draft');
    expect(wf).not.toContain('--latest');
  });
  it('attaches the IPA, its checksum and the source file, and passes no secrets or signing material', () => {
    expect(wf).toContain('source.json');
    expect(wf).toContain('.sha256');
    expect(wf).not.toMatch(/secrets\.(?!GITHUB_TOKEN)/);
    expect(wf).not.toMatch(/OSTREL_TEAM_ID|certificate|p12|mobileprovision/i);
  });
});
