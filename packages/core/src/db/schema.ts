// Row shapes as stored (snake_case). The SQL itself lives in db/migrations.
export type RepoRow = {
  id: number;
  url: string;
  name: string;
  badge_label: string | null;
  signing_key: string;
  added_at: number;
  consented_at: number;
  enabled: number;
  last_refreshed_at: number | null;
  key_changed: number;
  served_signing_key: string | null;
  /** Added by migration 0030. */
  kind?: 'catalog' | 'apk';
};

export type SourcePkgRow = {
  id: number;
  repo_id: number | null;
  pkg_id: string;
  version: number;
  sdk: number;
  lang: string | null;
  sha256: string;
  content_type: 'manga' | 'novel';
  content_warning: 'safe' | 'mixed' | 'nsfw';
  domains_json: string;
  perms_json: string;
  signing_key: string;
  trusted_at: number | null;
  enabled: number;
  error_count_24h: number;
  /** Added by migration 0030; absent on rows read before it ran. */
  backend?: 'js' | 'jvm';
  apk_sha256?: string | null;
  lib_version?: number | null;
  android_perms_json?: string | null;
};

export type SourceRow = {
  id: number;
  source_pkg_id: number;
  key: string;
  name: string;
  lang: string;
  home_url: string | null;
  message: string | null;
  pinned: number;
};
