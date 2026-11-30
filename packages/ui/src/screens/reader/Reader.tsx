import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createReaderStore, tapAction, type Chapter, type Core, type ImageRequest, type Manga, type ReaderDefaults, type ReadingMode } from '@ostrel/core';
import type { Page } from '@ostrel/shared';
import { Link, useParams, useSearchParams } from 'react-router';
import { Loader } from '../../brand/Loader';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { SourceInlineError } from '../../components/SourceInlineError';
import type { PageRef } from '../../offline/types';
import { usePlatform } from '../../platform/Platform';
import { useCore } from '../../shell/CoreProvider';
import { mangaKeys, useManga } from '../detail/queries';
import { ChapterTransition } from './ChapterTransition';
import { useBackToSeries } from './navigation';
import { PagedView } from './PagedView';
import { ReaderControls } from './ReaderControls';
import { ReaderSettings } from './ReaderSettings';
import { toImageRequest } from './use-page-image';
import { useReaderProgress } from './use-reader-progress';
import { WebtoonView } from './WebtoonView';

const settingsKey = ['settings', 'readerDefaults'] as const;

/** The route: `/manga/:mangaId/read/:chapterId`, optionally `?page=` (zero-based). A new chapter starts a fresh reader. */
export function ReaderRoute() {
  const params = useParams();
  const [search] = useSearchParams();
  const page = search.get('page');
  const start = page !== null && /^\d+$/.test(page) ? Number(page) : undefined;
  return <Reader key={params.chapterId} mangaId={Number(params.mangaId)} chapterId={Number(params.chapterId)} {...(start !== undefined ? { startPage: start } : {})} />;
}

/** Full-screen reader (mocks 19 to 21). It sits outside the tab shell, so there is no tab bar. */
export function Reader({ mangaId, chapterId, startPage }: { mangaId: number; chapterId: number; startPage?: number }) {
  const core = useCore();
  const detail = useManga(mangaId);
  const defaults = useQuery({ queryKey: settingsKey, queryFn: () => core.settings.get('readerDefaults') });
  const novel = detail.data?.manga.contentType === 'novel';
  const pages = useQuery({
    queryKey: ['pages', chapterId],
    queryFn: () => loadPages(core, chapterId, detail.data?.manga.sourceId ?? 0),
    enabled: detail.isSuccess && !novel,
    retry: false,
    staleTime: 5 * 60_000,
    gcTime: 60_000,
  });

  const backToSeries = useBackToSeries(mangaId);
  const back = (
    <Link to={backToSeries.href} onClick={backToSeries.onClick} className="btn">
      Back to series
    </Link>
  );
  const failed = detail.isError ? detail : defaults.isError ? defaults : pages.isError ? pages : null;
  if (failed)
    return (
      <div className="reader reader--note">
        <SourceInlineError error={failed.error} {...(detail.data ? { sourceId: detail.data.manga.sourceId } : {})} onRetry={() => void failed.refetch()} />
        {back}
      </div>
    );
  if (novel)
    return (
      <div className="reader reader--note">
        <EmptyState Icon={BookOpen} title="Novels open in the novel reader" text="This chapter is text, not pages." />
        {back}
      </div>
    );
  const chapter = detail.data?.chapters.find((c) => c.id === chapterId);
  if (detail.data && !chapter)
    return (
      <div className="reader reader--note">
        <InlineError message="That chapter is no longer in this series." />
        {back}
      </div>
    );
  if (!detail.data || !chapter || !pages.data || !defaults.data)
    return (
      <div className="reader reader--note">
        <Loader />
      </div>
    );
  return <ReaderBody manga={detail.data.manga} chapters={detail.data.chapters} chapter={chapter} pages={pages.data.pages} refs={pages.data.refs} defaults={defaults.data} startPage={startPage} />;
}

type Loaded = { pages: Page[]; refs: PageRef[] };

/**
 * The pages of a chapter as the reader shows them. `chapters.pageRefs` says where each page is: a downloaded chapter is
 * local files, anything else is remote (read through the image service). A Core that cannot answer yet falls back to
 * the remote page list, which is what every chapter used before downloads.
 */
async function loadPages(core: Core, chapterId: number, sourceId: number): Promise<Loaded> {
  try {
    const refs = await core.chapters.pageRefs(chapterId);
    if (refs.length > 0) return { refs, pages: refs.map((r): Page => (r.kind === 'remote' ? { url: r.url, ...(r.headers ? { headers: r.headers } : {}) } : { url: `local:${r.path}` })) };
  } catch (e) {
    // A Core whose page references are not built yet: the remote page list below is what every chapter used before.
    if (!(e instanceof Error && e.name === 'NotImplementedError')) throw e;
  }
  const pages = await core.chapters.pages(chapterId);
  return { pages, refs: pages.map((p): PageRef => ({ kind: 'remote', sourceId, url: p.url, ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}), ...(p.headers ? { headers: p.headers } : {}) } as PageRef)) };
}

function neighbours(chapters: Chapter[], current: Chapter): { prev: Chapter | null; next: Chapter | null } {
  // position 0 is the newest, so the chapter after this one in reading order has the next smaller position
  let next: Chapter | null = null;
  let prev: Chapter | null = null;
  for (const c of chapters) {
    if (c.position < current.position && (!next || c.position > next.position)) next = c;
    if (c.position > current.position && (!prev || c.position < prev.position)) prev = c;
  }
  return { prev, next };
}

function ReaderBody({ manga, chapters, chapter, pages, refs, defaults, startPage }: { manga: Manga; chapters: Chapter[]; chapter: Chapter; pages: Page[]; refs: PageRef[]; defaults: ReaderDefaults; startPage: number | undefined }) {
  const core = useCore();
  const platform = usePlatform();
  const client = useQueryClient();
  const total = pages.length;

  const [store] = useState(() =>
    createReaderStore({
      pages,
      chapterId: chapter.id,
      startIndex: startPage ?? (chapter.lastPageRead > 0 && !chapter.read ? chapter.lastPageRead : 0),
      mode: manga.readingMode ?? defaults.mode,
    }),
  );
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [ended, setEnded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { prev, next } = neighbours(chapters, chapter);

  useReaderProgress(store, chapter.id, total);

  const request = (i: number): PageRef => refs[i]!;
  /** Only remote pages are warmed in the image cache: a local page is a file already. */
  const warm = (i: number): ImageRequest[] => {
    const r = refs[i];
    return r && r.kind === 'remote' ? [toImageRequest(r)] : [];
  };

  // Warm the cache two pages ahead of what is on screen.
  const reach = state.mode === 'webtoon' ? Math.max(...state.decodedIndices) : state.index;
  useEffect(() => {
    const ahead = [reach + 1, reach + 2].filter((i) => i < total).flatMap(warm);
    if (ahead.length > 0) core.images.prefetch(ahead);
  }, [core, reach, total]);

  useEffect(() => {
    void platform.keepAwake(defaults.keepAwake);
    return () => void platform.keepAwake(false);
  }, [platform, defaults.keepAwake]);

  const act = (a: 'next' | 'prev' | 'toggle') => {
    if (a === 'toggle') return store.toggleControls();
    if (a === 'prev') return void store.prev();
    if (store.next() === 'chapter-end') setEnded(true);
  };

  useEffect(() => {
    if (state.mode === 'webtoon' || settingsOpen || ended) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') act(tapAction(state.mode, 'right', 'edges'));
      else if (e.key === 'ArrowLeft') act(tapAction(state.mode, 'left', 'edges'));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [state.mode, settingsOpen, ended]);

  const refreshManga = () => client.invalidateQueries({ queryKey: mangaKeys.one(manga.id) });
  const saveDefaults = useMutation({
    mutationFn: (next: ReaderDefaults) => core.settings.set('readerDefaults', next),
    onError: () => void client.invalidateQueries({ queryKey: settingsKey }),
  });
  /** The newest defaults, so two quick changes cannot overwrite each other with a stale copy. */
  const currentDefaults = () => client.getQueryData<ReaderDefaults>(settingsKey) ?? defaults;
  const changeMode = (mode: ReadingMode, forAll: boolean) => {
    store.setMode(mode);
    if (forAll) {
      // The default for every series; this series follows it, so its own override (if any) goes.
      const next = { ...currentDefaults(), mode };
      client.setQueryData(settingsKey, next);
      saveDefaults.mutate(next);
      if (manga.readingMode !== null) core.manga.setReadingMode(manga.id, null).then(refreshManga, () => undefined);
    } else {
      core.manga.setReadingMode(manga.id, mode).then(refreshManga, () => undefined);
    }
  };
  const useDefaultMode = () => {
    store.setMode(currentDefaults().mode);
    core.manga.setReadingMode(manga.id, null).then(refreshManga, () => undefined);
  };
  const toggle = (key: 'showPageNumber' | 'keepAwake' | 'cropBorders' | 'doubleTapZoom', value: boolean) => {
    const nextDefaults = { ...currentDefaults(), [key]: value };
    client.setQueryData(settingsKey, nextDefaults);
    saveDefaults.mutate(nextDefaults);
  };

  const webtoon = state.mode === 'webtoon';
  return (
    <div className="reader">
      {webtoon ? (
        <WebtoonView chapterKey={`chapter-${chapter.id}`} crop={defaults.cropBorders ? 'sides' : false} state={state} request={request} onIndex={(i) => store.onScrollIndex(i)} onTap={() => store.toggleControls()} footer={<ChapterTransition mangaId={manga.id} current={chapter} next={next} />} />
      ) : (
        <PagedView state={state} request={request} onAction={act} crop={defaults.cropBorders ? 'all' : false} zoom={defaults.doubleTapZoom} />
      )}
      {ended && !webtoon ? (
        <div className="reader__overlay">
          <ChapterTransition mangaId={manga.id} current={chapter} next={next} onBack={() => setEnded(false)} />
        </div>
      ) : null}
      {state.controlsVisible ? <ReaderControls mangaId={manga.id} mangaTitle={manga.title} chapter={chapter} prev={prev} next={next} state={state} onGoto={(i) => store.goto(i)} onSettings={() => setSettingsOpen(true)} /> : null}
      {!state.controlsVisible && defaults.showPageNumber ? <div className="reader__counter">{`${state.index + 1} / ${total}`}</div> : null}
      {settingsOpen ? <ReaderSettings mode={state.mode} ownMode={manga.readingMode !== null} defaults={defaults} onMode={changeMode} onUseDefault={useDefaultMode} onToggle={toggle} onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}
