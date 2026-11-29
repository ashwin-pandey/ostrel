import { execFileSync } from 'node:child_process';

/** What the web bundle knows about how it was made (see `BuildInfo` in @ostrel/ui). Computed when Vite builds. */
export type BuildInfo = { version: string; build: string; commit: string; dirty: boolean; builtAt: string; buildType: 'debug' | 'release' | 'unknown' };

type Env = Record<string, string | undefined>;

const defaultGit = (args: string): string => execFileSync('git', args.split(' '), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * The build number is the commit count, the same number scripts/ios-install.sh gives Xcode as CURRENT_PROJECT_VERSION. The
 * install script can pass its own values through OSTREL_* variables so the two never disagree; anything that is not the
 * expected shape is ignored. Outside a git checkout the build still succeeds and says `unknown`.
 */
export function computeBuildInfo(opts: { version: string; mode: string; env?: Env; git?: (args: string) => string; now?: Date }): BuildInfo {
  const env = opts.env ?? process.env;
  const git = opts.git ?? defaultGit;
  const ask = (args: string): string | undefined => {
    try {
      return git(args).trim();
    } catch {
      return undefined;
    }
  };
  const build = /^\d{1,9}$/.test(env.OSTREL_BUILD_NUMBER ?? '') ? env.OSTREL_BUILD_NUMBER! : /^\d{1,9}$/.test(ask('rev-list --count HEAD') ?? '') ? ask('rev-list --count HEAD')! : '0';
  const gitHash = ask('rev-parse HEAD');
  const commit = /^[0-9a-f]{7,40}$/.test(env.OSTREL_COMMIT ?? '') ? env.OSTREL_COMMIT! : /^[0-9a-f]{7,40}$/.test(gitHash ?? '') ? gitHash! : 'unknown';
  const dirty = env.OSTREL_DIRTY === '1' ? true : env.OSTREL_DIRTY === '0' ? false : (ask('status --porcelain --untracked-files=no') ?? '') !== '';
  const stamp = env.OSTREL_BUILT_AT !== undefined && !Number.isNaN(Date.parse(env.OSTREL_BUILT_AT)) && /^\d{4}-\d\d-\d\dT/.test(env.OSTREL_BUILT_AT) ? new Date(env.OSTREL_BUILT_AT) : (opts.now ?? new Date());
  const buildType = env.OSTREL_BUILD_TYPE === 'debug' || env.OSTREL_BUILD_TYPE === 'release' ? env.OSTREL_BUILD_TYPE : opts.mode === 'production' ? 'release' : 'debug';
  return { version: opts.version, build, commit, dirty, builtAt: stamp.toISOString(), buildType };
}
