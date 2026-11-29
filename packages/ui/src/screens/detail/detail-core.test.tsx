import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SourceError } from '@ostrel/core';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScriptedCore, type ScriptedSource } from '../../testing/scripted-core';
import { renderWithCore } from '../../testing/test-utils';
import { MangaDetail } from './MangaDetail';

// The series screen on the real Core: a series that was only seen in a list has no chapters and was never checked, so
// opening it must fetch its details and chapters once by itself.
vi.setConfig({ testTimeout: 20_000 });
afterEach(() => vi.unstubAllGlobals());

const chapters = [
  { key: '/c/2', name: 'Chapter 2', number: 2, uploadedAt: 2000 },
  { key: '/c/1', name: 'Chapter 1', number: 1, uploadedAt: 1000 },
];

function source(over: { chapters?: () => unknown; details?: () => unknown } = {}): ScriptedSource {
  return {
    id: 1,
    key: 'en',
    name: 'Demo Source',
    lang: 'en',
    script: ({ method }) => {
      if (method === 'getMangaDetails') return over.details ? over.details() : { key: '/series-one', title: 'Series One', description: 'A story.', author: 'Someone' };
      if (method === 'getChapters') return over.chapters ? over.chapters() : chapters;
      return { items: [], hasNext: false };
    },
  };
}

async function open(src: ScriptedSource, prepare?: (env: Awaited<ReturnType<typeof createScriptedCore>>, id: number) => Promise<void>) {
  const env = await createScriptedCore([src]);
  // What Browse leaves behind: a row from a list, with no chapters and no refresh.
  const m = await env.core.library.upsertFromSource(1, { key: '/series-one', title: 'Series One' });
  await prepare?.(env, m.id);
  const view = renderWithCore(
    <Routes>
      <Route path="/manga/:mangaId" element={<MangaDetail />} />
    </Routes>,
    { core: env.core, path: `/manga/${m.id}` },
  );
  const sourceCalls = (method: string) => env.calls.filter((c) => c.method === method).length;
  return { ...env, ...view, id: m.id, sourceCalls };
}

describe('MangaDetail on the real Core: a series that was never refreshed', () => {
  it('fetches its details and chapters by itself, once, and shows them', async () => {
    const env = await open(source());
    expect(await screen.findByRole('link', { name: /Chapter 2/ })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Chapter 1/ }).length).toBeGreaterThan(0);
    expect(await screen.findByText('A story.')).toBeInTheDocument();
    expect(screen.getByText('2 chapters')).toBeInTheDocument();
    expect(env.sourceCalls('getMangaDetails')).toBe(1);
    expect(env.sourceCalls('getChapters')).toBe(1);
  });

  it('shows a loading state for the chapter list while it fetches', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    await open(source({ chapters: () => gate.then(() => chapters) }));
    expect(await screen.findByRole('status', { name: /loading chapters/i })).toBeInTheDocument();
    expect(screen.queryByText('No chapters')).toBeNull();
    await act(async () => release());
    expect(await screen.findByRole('link', { name: /Chapter 2/ })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: /loading chapters/i })).toBeNull();
  });

  it('does not fetch again on later renders, and not when it opens again after a refresh', async () => {
    const env = await open(source());
    await screen.findByRole('link', { name: /Chapter 2/ });
    // A change that re-renders the screen (adding to the library) must not fetch again.
    await userEvent.click(screen.getByRole('button', { name: /Add to library/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /In library/ })).toBeInTheDocument());
    expect(env.sourceCalls('getChapters')).toBe(1);
    expect(env.sourceCalls('getMangaDetails')).toBe(1);
  });

  it('a failure shows a typed message with Retry, does not retry by itself, and Retry loads the chapters', async () => {
    let fail = true;
    const env = await open(
      source({
        chapters: () => {
          if (fail) throw new SourceError('https://secret.example.invalid exploded');
          return chapters;
        },
      }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The source had a problem');
    expect(document.body.textContent).not.toContain('secret.example.invalid');
    await new Promise((r) => setTimeout(r, 700));
    expect(env.sourceCalls('getChapters')).toBe(1); // no loop
    fail = false;
    await userEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('link', { name: /Chapter 2/ })).toBeInTheDocument();
    expect(env.sourceCalls('getChapters')).toBe(2);
  });
});

describe('MangaDetail on the real Core: a series that was already refreshed', () => {
  it('opens from the database without asking the source', async () => {
    const env = await open(source(), async (e, id) => {
      await e.core.manga.refresh(id);
      e.calls.length = 0;
    });
    expect(await screen.findByRole('link', { name: /Chapter 2/ })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(env.calls).toHaveLength(0);
  });
});
