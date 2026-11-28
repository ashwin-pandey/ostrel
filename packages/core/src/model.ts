import type { ContentWarning, Permission } from '@ostrel/shared';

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
};

export type SourcePkg = {
  id: number;
  repoId: number | null;
  pkgId: string;
  version: number;
  sdk: number;
  lang: string | null;
  sha256: string;
  contentWarning: ContentWarning;
  domains: string[];
  permissions: Permission[];
  signingKey: string;
  trustedAt: number | null;
  enabled: boolean;
  errorCount24h: number;
};
