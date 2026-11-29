import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeOffline, dl, renderOffline } from '../../testing/offline-fakes';
import { DownloadQueue } from '../downloads/DownloadQueue';
import { More } from '../settings/More';
import { renderWithCore } from '../../testing/test-utils';
import { DataAndStorage } from './DataAndStorage';

// jsdom has no layout: the rules that keep these screens from cramping or overlapping at 375 and 430 px are pinned here.
const dir = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(dir, '../../theme', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = ['shell.css', 'components.css', 'detail.css'].map(read).join('\n');
const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').map((x) => x.trim()).includes(selector)).map((m) => m[2]).join('');
const tokens = read('tokens.css');
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex: string) => [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16))).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const token = (name: string): string => {
  let v = new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim() ?? '';
  while (v.startsWith('var(')) v = new RegExp(`${v.slice(4, -1)}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim() ?? '';
  return v;
};

describe('Data and storage layout', () => {
  it('no select or full-width field sits in a row: the old cap picker made the select as wide as the row and crushed its label', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    await screen.findByText('1.5 GB used');
    expect(document.querySelector('select, .field')).toBeNull();
  });

  it('the cap choices are a segmented control with 44 px targets that never wrap or shrink to nothing', () => {
    expect(rule('.seg')).toMatch(/display:\s*flex/); // the cap control is a .seg
    expect(rule('.cap__seg button')).toMatch(/min-height:\s*44px/);
    expect(rule('.cap__seg button')).toMatch(/min-width:\s*0/);
    expect(rule('.cap__seg button')).toMatch(/flex:\s*1/);
    expect(rule('.cap__seg button')).toMatch(/white-space:\s*nowrap/);
    expect(rule(".cap__seg button[aria-checked='true']")).toMatch(/background/);
  });

  it('each cap has a heading with the current value on its right, which cannot overflow', () => {
    expect(rule('.cap__head')).toMatch(/display:\s*flex/);
    expect(rule('.cap__head')).toMatch(/justify-content:\s*space-between/);
    expect(rule('.cap__value')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.cap__value')).toMatch(/flex:\s*none/);
  });

  it('the total and the free space wrap instead of overflowing when the numbers are long', () => {
    expect(rule('.usage-card__head')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.usage__legend')).toMatch(/flex-wrap:\s*wrap/);
  });

  it('the legend text and the muted free-space text are readable on the white card (at least 4.5:1)', () => {
    expect(rule('.usage__legend')).toMatch(/color:\s*var\(--fg-2\)/);
    expect(contrast(token('--fg-2'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('--fg-3'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('the bar and legend use the brand tokens: rust, sun and a neutral', () => {
    expect(rule('.usage__seg--downloads')).toMatch(/var\(--brand-fill\)/);
    expect(rule('.usage__seg--imageCache')).toMatch(/var\(--sun-400\)/);
    expect(rule('.usage__seg--database')).toMatch(/var\(--ink-500\)/);
  });

  it('is in three sections with headings: Usage, Limits and Clean up', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    await screen.findByText('1.5 GB used');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['1.5 GB used', 'Limits', 'Clean up']);
  });

  it('the destructive actions are in their own section, each explained, with Delete styled as dangerous and Clear as a plain button', async () => {
    renderOffline(<DataAndStorage />, createFakeOffline());
    const clean = (await screen.findByRole('heading', { name: 'Clean up' })).closest('section')!;
    const clear = within(clean).getByRole('button', { name: 'Clear image cache' });
    const del = within(clean).getByRole('button', { name: 'Delete all downloads' });
    expect(del).toHaveClass('btn--danger');
    expect(clear).not.toHaveClass('btn--danger');
    expect(clear).not.toHaveClass('btn--primary');
    expect(within(clean).getByText(/Frees space\. Covers of your library and downloaded chapters stay\./)).toBeInTheDocument();
    expect(within(clean).getByText(/Removes every downloaded chapter from this phone\./)).toBeInTheDocument();
    expect(rule('.clean-item')).toMatch(/margin:\s*0 16px 20px/); // space below each, so the two are never touching
  });

  it('switch rows keep their label and hint on the left and the switch at a fixed size on the right', () => {
    expect(rule('.row .switch')).toMatch(/flex:\s*none/);
    expect(rule('.row .grow')).toMatch(/min-width:\s*0/);
  });
});

describe('More menu rows', () => {
  it('a long label or hint wraps instead of pushing the chevron out', () => {
    renderWithCore(<More />, { platform: { appVersion: '0.1.0' } });
    expect(screen.getByRole('link', { name: /Data and storage/ })).toBeInTheDocument();
    expect(rule('.row .t')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('.row .s')).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

describe('Downloads queue layout', () => {
  const failed = () => dl({ chapterId: 3, mangaTitle: 'A Very Long Series Title That Could Crush The Row', chapterName: 'Ch. 3', state: 'failed', error: 'timeout after 20 s while loading page 14 of this chapter' });

  it('a failed row keeps its reason under the title, and only the buttons sit on the right', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: [failed()] }));
    const row = (await screen.findByText(/A Very Long Series Title/)).closest('li')!;
    const text = row.querySelector('.grow')!;
    expect(within(text as HTMLElement).getByText(/Failed: timeout after 20 s/)).toBeInTheDocument();
    const actions = row.querySelector('.dq-actions')!;
    expect(within(actions as HTMLElement).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
    expect(within(actions as HTMLElement).getByRole('button', { name: /Cancel/ })).toBeInTheDocument();
    expect(actions.textContent).not.toMatch(/Failed/);
  });

  it('a running or waiting row shows its short state on the right, next to nothing else', async () => {
    renderOffline(<DownloadQueue />, createFakeOffline({ items: [dl({ state: 'running', pagesDone: 1, pageCount: 4 }), dl({ chapterId: 2, state: 'queued' })] }));
    const running = (await screen.findByText('25%')).closest('li')!;
    expect(running.querySelector('.dq-actions')).not.toBeNull();
    expect(within(running).getByText('25%').closest('.dq-actions')).not.toBeNull();
  });

  it('the title is cut with an ellipsis, the reason wraps, nothing is limited to a fraction of the row, and the buttons are 44 px', () => {
    expect(rule('.dq-row .t')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.dq-reason')).toMatch(/white-space:\s*normal/);
    expect(rule('.dq-state')).not.toMatch(/max-width/);
    expect(rule('.dq-actions')).toMatch(/flex:\s*none/);
    expect(rule('.btn--touch')).toMatch(/min-height:\s*44px/);
  });
});
