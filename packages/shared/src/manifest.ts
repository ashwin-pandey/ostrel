import { z } from 'zod';
import {
  ContentTypeSchema,
  ContentWarningSchema,
  DomainListSchema,
  PackageIdSchema,
  PermissionSchema,
  PositiveIntSchema,
  SubSourceListSchema,
} from './source-types';

/** Contents of `manifest.json` inside a source package. Unknown fields are ignored. */
export const ManifestSchema = z
  .object({
    id: PackageIdSchema,
    name: z.string().min(1).max(200),
    version: PositiveIntSchema,
    sdk: PositiveIntSchema,
    contentWarning: ContentWarningSchema,
    /** What the source provides; defaults to manga when omitted. Must match between index and manifest. */
    contentType: ContentTypeSchema.default('manga'),
    domains: DomainListSchema,
    permissions: z.array(PermissionSchema).max(4),
    sources: SubSourceListSchema,
  })
  .superRefine((m, ctx) => {
    if (new Set(m.permissions).size !== m.permissions.length) {
      ctx.addIssue({ code: 'custom', path: ['permissions'], message: 'duplicate permissions' });
    }
    const hasNet = m.permissions.includes('net');
    if (m.domains.length > 0 && !hasNet) {
      ctx.addIssue({ code: 'custom', path: ['permissions'], message: 'domains require the net permission' });
    }
    if (hasNet && m.domains.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['domains'], message: 'the net permission requires at least one domain' });
    }
  });

export type Manifest = z.infer<typeof ManifestSchema>;
