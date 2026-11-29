import type { ContentType, ContentWarning, Permission, RepoKind, SourceBackend } from '@ostrel/shared';

export type Repo = {
  id: number;
  url: string;
  name: string;
  badgeLabel: string | null;
  signingKey: string;
  addedAt: number;
  consentedAt: number;
  enabled: boolean;
  lastRefreshedAt: number | null;
  /** The repository's URL now serves a different signing key; its sources stay hidden until it is re-added. */
  keyChanged: boolean;
  /** The key the repository's URL serves now, when it differs from `signingKey`; otherwise null. */
  servedSigningKey: string | null;
  /** Absent means a signed catalog. */
  kind?: RepoKind;
};

export type SourcePkg = {
  id: number;
  repoId: number | null;
  pkgId: string;
  version: number;
  sdk: number;
  lang: string | null;
  sha256: string;
  contentType: ContentType;
  contentWarning: ContentWarning;
  domains: string[];
  permissions: Permission[];
  signingKey: string;
  trustedAt: number | null;
  enabled: boolean;
  errorCount24h: number;
  /** Absent means `js`. */
  backend?: SourceBackend;
};
