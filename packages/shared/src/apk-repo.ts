import { z } from 'zod';
import { ContentWarningSchema, HttpOrHttpsUrlSchema, PositiveIntSchema } from './source-types';

// Rows of an APK extension repository (decision D8, J1.4). These repositories are not signed by Ostrel: trust is the
// TLS connection, then the APK's SHA-256, then the signer certificate pinned at first install. Everything here is
// untrusted input; the parser (J5.1) validates each row with these schemas before anything is stored.

/** An Android package name such as `com.example.ext`. */
export const ApkPackageNameSchema = z.string().max(200).regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/, 'not an Android package name');

/** One source inside an extension. `key` is the extension's own source id, a decimal string. */
export const ApkSubSourceSchema = z.object({
  key: z.string().regex(/^[0-9]{1,20}$/, 'not a source id'),
  name: z.string().min(1).max(200),
  lang: z.string().regex(/^(?:all|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/, 'not a language code'),
  /** May be plain http: extensions list the address of the site as it is. */
  homeUrl: HttpOrHttpsUrlSchema.optional(),
});
export type ApkSubSource = z.infer<typeof ApkSubSourceSchema>;

export const ApkRepoEntrySchema = z.object({
  pkg: ApkPackageNameSchema,
  name: z.string().min(1).max(200),
  /** The Android versionCode: strictly increasing per package. */
  versionCode: PositiveIntSchema,
  /** The extension library version (1.4 is 14, 1.5 is 15). */
  libVersion: PositiveIntSchema,
  /** SHA-256 of the signer certificate, lowercase hex. */
  signerSha256: z.string().regex(/^[0-9a-f]{64}$/, 'not a sha256 hex digest'),
  /** File name of the APK next to the index: no directories, so it cannot point elsewhere. */
  apk: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*\.apk$/, 'not a plain APK file name').refine((n) => !n.includes('..'), 'not a plain APK file name'),
  lang: z.string().max(40).optional(),
  contentWarning: ContentWarningSchema,
  sources: z.array(ApkSubSourceSchema).min(1).max(200),
});
export type ApkRepoEntry = z.infer<typeof ApkRepoEntrySchema>;

/** What an APK repository is, as stored in `repo.kind`. */
export const REPO_KINDS = ['catalog', 'apk'] as const;
export type RepoKind = (typeof REPO_KINDS)[number];
export const RepoKindSchema = z.enum(REPO_KINDS);
