import type { Permission } from '@ostrel/shared';
import type { SourcePkgRow } from '../db/schema';
import type { SourcePkg } from '../model';

function parseList<T>(json: string, what: string): T[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new Error(`stored ${what} is not a list`);
  return value as T[];
}

export const toSourcePkg = (r: SourcePkgRow): SourcePkg => ({
  id: r.id,
  repoId: r.repo_id,
  pkgId: r.pkg_id,
  version: r.version,
  sdk: r.sdk,
  lang: r.lang,
  sha256: r.sha256,
  contentType: r.content_type,
  contentWarning: r.content_warning,
  domains: parseList<string>(r.domains_json, 'domains'),
  permissions: parseList<Permission>(r.perms_json, 'permissions'),
  signingKey: r.signing_key,
  trustedAt: r.trusted_at,
  enabled: r.enabled === 1,
  errorCount24h: r.error_count_24h,
  ...(r.backend === 'jvm' ? { backend: 'jvm' as const } : {}),
});
