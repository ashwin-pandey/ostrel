import { z } from 'zod';
import { DomainSchema } from './domain';

export const CONTENT_WARNINGS = ['safe', 'mixed', 'nsfw'] as const;
export type ContentWarning = (typeof CONTENT_WARNINGS)[number];
export const ContentWarningSchema = z.enum(CONTENT_WARNINGS);

export const PERMISSIONS = ['net', 'cookies', 'storage', 'captcha'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const PermissionSchema = z.enum(PERMISSIONS);

/** Reverse-domain style package id, e.g. `com.example.mysource`. */
export const PackageIdSchema = z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)+$/, 'not a valid package id').max(128);

export const PositiveIntSchema = z.number().int().positive();

export const DomainListSchema = z.array(DomainSchema).max(50);

/** One source exposed by a package (a package may expose several, e.g. one per language). */
export const SubSourceSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'not a valid source key'),
  name: z.string().min(1).max(200),
  lang: z.string().regex(/^(?:all|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/, 'not a valid language code'),
  homeUrl: z.string().max(2048).startsWith('https://').optional(),
  message: z.string().max(500).optional(),
});
export type SubSource = z.infer<typeof SubSourceSchema>;

export const SubSourceListSchema = z
  .array(SubSourceSchema)
  .min(1)
  .max(100)
  .refine((list) => new Set(list.map((s) => s.key)).size === list.length, 'duplicate source keys');
