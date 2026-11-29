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

// ---------------------------------------------------------------------------
// Source output types (T1.1). Everything a source returns is untrusted and is
// validated with these schemas before it reaches the database or the UI.
// ---------------------------------------------------------------------------

const HttpsUrlSchema = z.string().max(2048).startsWith('https://');
/** http or https only. For rows that come from APK extensions, which may list plain http addresses. Never use it for JS sources. */
export const HttpOrHttpsUrlSchema = z.string().max(2048).regex(/^https?:\/\//, 'not an http or https address');

/** What runs a source: sandboxed JavaScript, or an Android extension on the on-device JVM (decision D8). */
export const SOURCE_BACKENDS = ['js', 'jvm'] as const;
export type SourceBackend = (typeof SOURCE_BACKENDS)[number];
export const SourceBackendSchema = z.enum(SOURCE_BACKENDS);
const KeySchema = z.string().min(1).max(512);
const ShortTextSchema = z.string().max(200);

export const MANGA_STATUSES = ['unknown', 'ongoing', 'completed', 'hiatus', 'cancelled', 'licensed', 'publishingFinished'] as const;
export type MangaStatus = (typeof MANGA_STATUSES)[number];
export const MangaStatusSchema = z.enum(MANGA_STATUSES);

/** Whether library updates should keep checking a series: `once` skips it (known finished or one-shot). */
export const UPDATE_STRATEGIES = ['always', 'once'] as const;
export type UpdateStrategy = (typeof UPDATE_STRATEGIES)[number];
export const UpdateStrategySchema = z.enum(UPDATE_STRATEGIES);

/** A small flat bag a source may attach to a series or chapter for its own use (never shown to the user). */
export const MemoSchema = z
  .record(z.string().max(64), z.union([z.string().max(500), z.number().finite(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 20, 'at most 20 memo entries');
export type Memo = z.infer<typeof MemoSchema>;

export const SMangaSchema = z.object({
  key: KeySchema,
  title: z.string().min(1).max(500),
  coverUrl: HttpsUrlSchema.optional(),
  author: ShortTextSchema.optional(),
  artist: ShortTextSchema.optional(),
  description: z.string().max(10_000).optional(),
  status: MangaStatusSchema.optional(),
  genres: z.array(z.string().min(1).max(100)).max(100).optional(),
  updateStrategy: UpdateStrategySchema.optional(),
  memo: MemoSchema.optional(),
});
export type SManga = z.infer<typeof SMangaSchema>;

export const SChapterSchema = z.object({
  key: KeySchema,
  name: z.string().max(500),
  number: z.number().finite().optional(),
  scanlator: ShortTextSchema.optional(),
  /** Milliseconds since the Unix epoch. */
  uploadedAt: z.number().int().nonnegative().optional(),
  memo: MemoSchema.optional(),
});
export type SChapter = z.infer<typeof SChapterSchema>;

/**
 * `url` is the page URL. If the source gives `imageUrl`, that is the image to load; otherwise the image is `url`,
 * resolved first through the source's `getImageUrl` when it has one (two-step sources).
 */
export const PageSchema = z.object({
  url: HttpsUrlSchema,
  imageUrl: HttpsUrlSchema.optional(),
  headers: z.record(z.string().max(100), z.string().max(2048)).optional(),
});
export type Page = z.infer<typeof PageSchema>;

export const MangaPageSchema = z.object({
  items: z.array(SMangaSchema).max(500),
  hasNext: z.boolean(),
});
export type MangaPage = z.infer<typeof MangaPageSchema>;

// Output of APK extensions (decision D8): the same shapes, but addresses may be plain http, because an extension
// lists the site as it is. Only the invoker uses these, and only for packages whose backend is jvm.
export const SMangaJvmSchema = SMangaSchema.extend({ coverUrl: HttpOrHttpsUrlSchema.optional() });
export const PageJvmSchema = PageSchema.extend({ url: HttpOrHttpsUrlSchema, imageUrl: HttpOrHttpsUrlSchema.optional() });
export const MangaPageJvmSchema = z.object({ items: z.array(SMangaJvmSchema).max(500), hasNext: z.boolean() });

const OptionSchema = z.object({ value: z.string().max(200), label: z.string().min(1).max(200) });
const OptionListSchema = z.array(OptionSchema).min(1).max(200);
const DefKeySchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'not a valid key');
const LabelSchema = z.string().min(1).max(200);

export const FilterDefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('select'), key: DefKeySchema, label: LabelSchema, options: OptionListSchema, default: z.string().max(200).optional() }),
  z.object({ type: z.literal('multi'), key: DefKeySchema, label: LabelSchema, options: OptionListSchema, default: z.array(z.string().max(200)).max(200).optional() }),
  z.object({ type: z.literal('toggle'), key: DefKeySchema, label: LabelSchema, default: z.boolean().optional() }),
  z.object({ type: z.literal('text'), key: DefKeySchema, label: LabelSchema, default: z.string().max(500).optional() }),
  /** Each option can be ignored, included or excluded (genre filters). Value: `{ include, exclude }`. */
  z.object({ type: z.literal('tristate'), key: DefKeySchema, label: LabelSchema, options: OptionListSchema }),
  /** Choose a field and a direction. Value: `{ value, ascending }`. */
  z.object({ type: z.literal('sort'), key: DefKeySchema, label: LabelSchema, options: OptionListSchema, default: z.object({ value: z.string().max(200), ascending: z.boolean() }).optional() }),
  /** Layout only. */
  z.object({ type: z.literal('header'), label: LabelSchema }),
  z.object({ type: z.literal('separator') }),
]);
export type FilterDef = z.infer<typeof FilterDefSchema>;

export const FilterValuesSchema = z.record(
  DefKeySchema,
  z.union([
    z.string().max(500),
    z.array(z.string().max(200)).max(200),
    z.boolean(),
    z.object({ include: z.array(z.string().max(200)).max(200), exclude: z.array(z.string().max(200)).max(200) }),
    z.object({ value: z.string().max(200), ascending: z.boolean() }),
  ]),
);
export type FilterValues = z.infer<typeof FilterValuesSchema>;

const SummarySchema = z.string().max(500).optional();

export const SettingDefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('toggle'), key: DefKeySchema, label: LabelSchema, summary: SummarySchema, default: z.boolean().optional() }),
  z.object({ type: z.literal('text'), key: DefKeySchema, label: LabelSchema, summary: SummarySchema, /** The value is a password or token: show it masked. */ secret: z.boolean().optional(), default: z.string().max(500).optional() }),
  z.object({ type: z.literal('select'), key: DefKeySchema, label: LabelSchema, summary: SummarySchema, options: OptionListSchema, default: z.string().max(200).optional() }),
  z.object({ type: z.literal('multi'), key: DefKeySchema, label: LabelSchema, summary: SummarySchema, options: OptionListSchema, default: z.array(z.string().max(200)).max(200).optional() }),
  /** Layout only: a title above the settings that follow (an Android preference category). */
  z.object({ type: z.literal('header'), label: LabelSchema }),
]);
export type SettingDef = z.infer<typeof SettingDefSchema>;

export const READING_MODES = ['paged-ltr', 'paged-rtl', 'vertical', 'webtoon'] as const;
export type ReadingMode = (typeof READING_MODES)[number];
export const ReadingModeSchema = z.enum(READING_MODES);

// ---- content types and novels ------------------------------------------------------------------------------------

/** What a source provides. 'anime' is reserved: the schema knows it, the installer rejects it until it is built. */
export const CONTENT_TYPES = ['manga', 'novel', 'anime'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export const ContentTypeSchema = z.enum(CONTENT_TYPES);

export const SUPPORTED_CONTENT_TYPES = ['manga', 'novel'] as const satisfies readonly ContentType[];
export type SupportedContentType = (typeof SUPPORTED_CONTENT_TYPES)[number];
export const isSupportedContentType = (t: ContentType): t is SupportedContentType => (SUPPORTED_CONTENT_TYPES as readonly string[]).includes(t);

/**
 * A novel chapter as structured text, never HTML: the source turns the page into these blocks (it has the host's
 * html parser for that), so nothing from the network is ever rendered as markup.
 */
export const NovelSpanSchema = z.object({
  text: z.string().min(1).max(20000),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
});
export type NovelSpan = z.infer<typeof NovelSpanSchema>;

const SpansSchema = z.array(NovelSpanSchema).min(1).max(200);

export const NovelBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('p'), spans: SpansSchema }),
  z.object({ type: z.literal('h'), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), spans: SpansSchema }),
  z.object({ type: z.literal('quote'), spans: SpansSchema }),
  z.object({ type: z.literal('img'), url: HttpsUrlSchema, alt: z.string().max(500).optional() }),
  z.object({ type: z.literal('hr') }),
]);
export type NovelBlock = z.infer<typeof NovelBlockSchema>;

export const NovelChapterContentSchema = z.object({
  title: z.string().max(500).optional(),
  blocks: z.array(NovelBlockSchema).max(5000),
});
export type NovelChapterContent = z.infer<typeof NovelChapterContentSchema>;
