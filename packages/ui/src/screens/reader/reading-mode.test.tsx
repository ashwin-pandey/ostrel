import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Core } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScriptedCore } from '../../testing/scripted-core';
import { renderWithCore } from '../../testing/test-utils';
import { ReaderRoute } from './Reader';

// The reading mode on the real Core. The default lives in the `readerDefaults.mode` setting; a series may have an
// override of its own (`manga.readingMode`). Picking a mode sets the default for every series unless the user turns
// "Use for all series" off, in which case only this series gets an override.
vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined));

const pages = [{ url: 'https://example.invalid/p/1' }, { url: 'https://example.invalid/p/2' }];

async function setup() {
  const env = await createScriptedCore([
    {
      id: 1,
      key: 'en',
      name: 'Demo Source',
      lang: 'en',
      script: ({ method }) => {
        if (method === 'getChapters') return [{ key: '/c/1', name: 'Chapter 1', number: 1 }];
        if (method === 'getPages') return pages;
        return { key: '/s', title: 'Series' };
      },
    },
  ]);
  const ids: number[] = [];
  for (const key of ['/series-a', '/series-b']) {
    const m = await env.core.library.upsertFromSource(1, { key, title: key === '/series-a' ? 'Series A' : 'Series B' });
    await env.core.manga.refresh(m.id);
    ids.push(m.id);
  }
  // Images are not what is tested: a stub image service stands in for the file cache.
  const images = { load: async () => ({ path: 'p.jpg', mime: 'image/jpeg' as const, size: 1 }), prefetch: () => undefined, clear: async () => undefined, usage: async () => ({ bytes: 0, count: 0 }), pin: async () => undefined };
  const core = { ...env.core, images } as unknown as Core;
  const chapterOf = async (mangaId: number) => (await env.core.manga.get(mangaId)).chapters[0]!.id;
  return { ...env, core, a: ids[0]!, b: ids[1]!, chapterOf };
}

async function openReader(s: Awaited<ReturnType<typeof setup>>, mangaId: number) {
  const chapterId = await s.chapterOf(mangaId);
  const view = renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId/read/:chapterId" element={<ReaderRoute />} />
    </Routes>,
    { core: s.core, path: `/manga/${mangaId}/read/${chapterId}` },
  );
  current = view;
  await waitFor(() => expect(document.querySelector('[data-zone], [data-mode="webtoon"]')).not.toBeNull());
  return view;
}
const openSettings = async () => {
  // The controls stay up after a sheet closes; a tap on the middle would hide them.
  if (!screen.queryByRole('button', { name: 'Reader settings' })) {
    const target = (document.querySelector('[data-zone="center"]') ?? document.querySelector('[data-mode="webtoon"]')) as HTMLElement;
    await userEvent.click(target);
  }
  await userEvent.click(await screen.findByRole('button', { name: 'Reader settings' }));
  return screen.findByRole('dialog', { name: 'Reader' });
};
const pressed = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
const pick = (dialog: HTMLElement, label: string) => userEvent.click(within(dialog).getByRole('button', { name: label }));
let current: { unmount: () => void } | undefined;
const closeAndReset = () => current?.unmount();

describe('reading mode for all series', () => {
  it('a series with no override opens in the default mode (left to right at first)', async () => {
    const s = await setup();
    await openReader(s, s.a);
    expect(pressed(await openSettings())).toEqual(['Left to right']);
  });

  it('choosing Vertical with "Use for all series" on makes a second, never-opened series open vertical', async () => {
    const s = await setup();
    await openReader(s, s.a);
    let dialog = await openSettings();
    const all = within(dialog).getByRole('switch', { name: 'Use for all series' });
    expect(all).toBeChecked();
    await pick(dialog, 'Vertical');
    await waitFor(async () => expect((await s.core.settings.get('readerDefaults')).mode).toBe('vertical'));
    expect((await s.core.manga.get(s.a)).manga.readingMode).toBeNull(); // this series' override is cleared
    expect(pressed(dialog)).toEqual(['Vertical']);
    closeAndReset();

    await openReader(s, s.b);
    dialog = await openSettings();
    expect(pressed(dialog)).toEqual(['Vertical']);
    expect(within(dialog).queryByText(/uses its own mode/i)).toBeNull();
  });

  it('with the switch off, only this series gets the mode and a second series stays on the default', async () => {
    const s = await setup();
    await openReader(s, s.a);
    let dialog = await openSettings();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Use for all series' }));
    await pick(dialog, 'Webtoon');
    await waitFor(async () => expect((await s.core.manga.get(s.a)).manga.readingMode).toBe('webtoon'));
    expect((await s.core.settings.get('readerDefaults')).mode).toBe('paged-ltr'); // the default is left alone
    closeAndReset();

    await openReader(s, s.b);
    dialog = await openSettings();
    expect(pressed(dialog)).toEqual(['Left to right']);
  });

  it('a series with its own mode keeps it when the default changes elsewhere, and says so', async () => {
    const s = await setup();
    await s.core.manga.setReadingMode(s.a, 'paged-rtl');
    const settings = await s.core.settings.get('readerDefaults');
    await s.core.settings.set('readerDefaults', { ...settings, mode: 'vertical' });
    await openReader(s, s.a);
    const dialog = await openSettings();
    expect(pressed(dialog)).toEqual(['Right to left']);
    expect(within(dialog).getByText('This series uses its own mode')).toBeInTheDocument();
    closeAndReset();
    await openReader(s, s.b);
    expect(pressed(await openSettings())).toEqual(['Vertical']);
  });

  it('"Use the default" clears the override and the series returns to the default', async () => {
    const s = await setup();
    await s.core.manga.setReadingMode(s.a, 'webtoon');
    await openReader(s, s.a);
    const dialog = await openSettings();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the default' }));
    await waitFor(async () => expect((await s.core.manga.get(s.a)).manga.readingMode).toBeNull());
    await waitFor(() => expect(pressed(dialog)).toEqual(['Left to right']));
    expect(within(dialog).queryByText(/uses its own mode/i)).toBeNull();
    closeAndReset();
    await openReader(s, s.a);
    expect(pressed(await openSettings())).toEqual(['Left to right']);
  });

  it('no hint for a series without an override', async () => {
    const s = await setup();
    await openReader(s, s.a);
    const dialog = await openSettings();
    expect(within(dialog).queryByText(/uses its own mode/i)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Use the default' })).toBeNull();
  });

  it('"Use for all series" is on every time the sheet opens, and nothing remembers it being off', async () => {
    const s = await setup();
    await openReader(s, s.a);
    let dialog = await openSettings();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Use for all series' }));
    expect(within(dialog).getByRole('switch', { name: 'Use for all series' })).not.toBeChecked();
    await userEvent.click(document.querySelector('.sheet-backdrop') as HTMLElement); // close
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reader' })).toBeNull());
    dialog = await openSettings();
    expect(within(dialog).getByRole('switch', { name: 'Use for all series' })).toBeChecked();
  });

  it('the sentence under the modes follows the switch and no longer says "remembered for this series"', async () => {
    const s = await setup();
    await openReader(s, s.a);
    const dialog = await openSettings();
    expect(within(dialog).getByText('Applies to all series.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Use for all series' }));
    expect(within(dialog).getByText('Only this series.')).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/remembered for this series/i);
  });

  it('the other reader switches are unaffected and still global', async () => {
    const s = await setup();
    await openReader(s, s.a);
    const dialog = await openSettings();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Show page number' }));
    await waitFor(async () => expect((await s.core.settings.get('readerDefaults')).showPageNumber).toBe(false));
    expect((await s.core.settings.get('readerDefaults')).mode).toBe('paged-ltr');
  });
});
