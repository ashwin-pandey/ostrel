import type { ReactNode } from 'react';
import type { ContentType, ContentWarning } from '@ostrel/shared';

export type ChipTone = 'leaf' | 'sun' | 'rust' | 'brand' | 'grid' | 'ink';

export function Chip({ tone = 'ink', children }: { tone?: ChipTone; children: ReactNode }) {
  return <span className={`chip chip--${tone}`}>{children}</span>;
}

const WARNING: Record<ContentWarning, { label: string; tone: ChipTone }> = {
  safe: { label: 'Safe', tone: 'leaf' },
  mixed: { label: 'Mixed', tone: 'sun' },
  nsfw: { label: 'NSFW', tone: 'rust' },
};

export function ContentWarningChip({ warning }: { warning: ContentWarning }) {
  const { label, tone } = WARNING[warning];
  return <Chip tone={tone}>{label}</Chip>;
}

/** Manga is the default and needs no label; anything else is named so it is never a surprise. */
export function ContentTypeChip({ type }: { type: ContentType }) {
  if (type === 'manga') return null;
  return <Chip tone="brand">{type === 'novel' ? 'Novel' : 'Anime'}</Chip>;
}
