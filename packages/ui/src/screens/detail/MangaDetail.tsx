import { Loading } from '../../components/Loading';
import { CoverTile } from '../../components/Cover';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowUpDown, CheckCheck, Download, FolderOpen, Globe, Heart, ListChecks, Play, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Category, Manga } from '@ostrel/core';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { Chip, type ChipTone } from '../../components/Chip';
import { ExpandableText } from '../../components/ExpandableText';
import { InlineError } from '../../components/InlineError';
import { SourceInlineError } from '../../components/SourceInlineError';
import { ScreenBar } from '../../components/ScreenBar';
import { useErrorKind } from '../../lib/connectivity';
import { languageTag } from '../../lib/format';
import { usePlatform } from '../../platform/Platform';
import { mangaRoutes, routes } from '../../routes';
import { useVerifying, VerifyingNote } from '../../lib/use-verifying';
import { useCore } from '../../shell/CoreProvider';
import { describeError } from '../browse/errors';
import { useSourceEntries } from '../browse/queries';
import { libraryKeys } from '../library/queries';
import { FROM_SERIES } from '../reader/navigation';
import { DownloadSheet } from '../downloads/DownloadSheet';
import { useDownloads, useRefreshOnDownloaded } from '../downloads/useDownloads';
import { CategoryPickerSheet } from './CategoryPickerSheet';
import { availableSorts, sortChapters, useChapterSort } from './chapter-sort';
import { ChapterList } from './ChapterList';
import { ChapterSortSheet } from './ChapterSortSheet';
import { ChapterSelectionBar } from './ChapterSelectionBar';
import { mangaKeys, resumeTarget, useChapterActions, useManga, useRefreshManga, useSetCategories, useSetInLibrary } from './queries';

const STATUS: Record<Manga['status'], { label: string; tone: ChipTone }> = {
  unknown: { label: 'Unknown', tone: 'ink' },
  ongoing: { label: 'Ongoing', tone: 'leaf' },
  completed: { label: 'Completed', tone: 'brand' },
  hiatus: { label: 'On hiatus', tone: 'sun' },
  cancelled: { label: 'Cancelled', tone: 'rust' },
  licensed: { label: 'Licensed', tone: 'sun' },
  publishingFinished: { label: 'Publishing finished', tone: 'brand' },
};


/** A series: header, library toggle, refresh, description, and the chapter list with selection (mocks 17 and 18). */
export function MangaDetail() {
  const core = useCore();
  const platform = usePlatform();
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const mangaId = Number(useParams().mangaId);

  const detail = useManga(mangaId);
  const sources = useSourceEntries();
  const verifying = useVerifying(detail.data?.manga.sourceId);
  const refresh = useRefreshManga(mangaId);
  const refreshKind = useErrorKind(refresh.error);
  const actions = useChapterActions(mangaId);
  const setInLibrary = useSetInLibrary(mangaId);
  const setCategories = useSetCategories(mangaId);
  const [categoryEdit, setCategoryEdit] = useState<{ categories: Category[]; current: number[] } | null>(null);

  // A series that was only seen in a list has no chapters and was never checked: fetch its details and chapters once on
  // open. The ref keeps a failure from retrying by itself; Retry and Refresh are the user's.
  const autoRefreshed = useRef<number | null>(null);
  const startRefresh = refresh.mutate;
  useEffect(() => {
    const d = detail.data;
    if (!d || autoRefreshed.current === mangaId) return;
    if (d.manga.lastCheckedAt === null && d.chapters.length === 0) {
      autoRefreshed.current = mangaId;
      startRefresh();
    }
  }, [detail.data, mangaId, startRefresh]);

  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [picker, setPicker] = useState<Category[] | null>(null);
  const [chapterSort, setChapterSort] = useChapterSort(mangaId);
  const [sortOpen, setSortOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const downloads = useDownloads();
  useRefreshOnDownloaded(mangaId, mangaKeys.one);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const openInBrowser = useMutation({
    mutationFn: async () => {
      const url = await core.manga.url(mangaId);
      if (!url || !/^https:\/\//i.test(url)) throw new Error('no page');
      await platform.openUrl(url);
    },
  });

  const back = { onClick: () => (location.key === 'default' ? navigate(routes.library) : navigate(-1)), label: 'Back' };

  if (detail.isError && !detail.data) {
    return (
      <main className="screen">
        <ScreenBar title="Details" back={back} />
        <InlineError message={describeError(detail.error)} onRetry={() => void detail.refetch()} />
      </main>
    );
  }
  if (!detail.data) {
    return (
      <main className="screen">
        <ScreenBar title="Details" back={back} />
        <Loading label="Loading series" />
      </main>
    );
  }

  const { manga, chapters } = detail.data;
  const source = sources.data?.find((s) => s.id === manga.sourceId);
  const people = [...new Set([manga.author, manga.artist].filter((p): p is string => Boolean(p)))].join(' · ');
  const status = STATUS[manga.status];
  const target = resumeTarget(chapters);
  // A stored sort that this source cannot do (it gave no dates) falls back to the source order.
  const sortOptions = availableSorts(chapters);
  const sortInUse = sortOptions.includes(chapterSort) ? chapterSort : 'source';
  const sorted = sortChapters(chapters, sortInUse);
  const activity = new Map<number, 'queued' | 'running' | 'failed'>();
  for (const i of downloads.items) if (i.state !== 'done') activity.set(i.chapterId, i.state);
  const inQueue = new Set([...activity].filter(([, state]) => state !== 'failed').map(([id]) => id));
  const chapterCount = `${chapters.length} chapter${chapters.length === 1 ? '' : 's'}`;
  const description = manga.description ?? '';

  /** Opens the picker for a series that is already in the library, with every category and the ones it is in now. */
  const openCategories = async () => {
    const [all, current] = await Promise.all([
      client.fetchQuery({ queryKey: libraryKeys.categories, queryFn: () => core.categories.list(), staleTime: 0 }),
      core.library.categoryIdsOf(manga.id),
    ]);
    setCategoryEdit({ categories: [...all].sort((a, b) => a.sort - b.sort), current });
  };
  const createCategory = async (name: string) => {
    const made = await core.categories.create(name);
    await client.invalidateQueries({ queryKey: libraryKeys.categories });
    return made;
  };

  const toggleLibrary = async () => {
    if (manga.inLibrary) return setInLibrary.mutate({ value: false });
    const categories = await client.ensureQueryData({ queryKey: libraryKeys.categories, queryFn: () => core.categories.list() });
    const visible = categories.filter((c) => !c.hidden).sort((a, b) => a.sort - b.sort);
    if (visible.length > 0) setPicker(visible);
    else setInLibrary.mutate({ value: true });
  };

  /** The chapters read before this one: those the source lists after it (it lists the newest first). */
  const olderThan = (id: number) => {
    const at = chapters.find((c) => c.id === id);
    return at ? chapters.filter((c) => c.position > at.position) : [];
  };
  const unread = chapters.filter((c) => !c.read);
  const chosen = chapters.filter((c) => selected?.has(c.id));
  const finishSelection = { onSuccess: () => setSelected(null) };
  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <main className={`screen detail${!selected && target ? ' detail--cta' : ''}`}>
      {selected ? (
        <ScreenBar
          title={`${selected.size} selected`}
          back={{ onClick: () => setSelected(null), label: 'Cancel' }}
          actions={
            <button type="button" className="icon-btn" aria-label="Select all" onClick={() => setSelected(new Set(sorted.map((c) => c.id)))}>
              <CheckCheck size={22} strokeWidth={1.5} aria-hidden="true" />
            </button>
          }
        />
      ) : (
        <ScreenBar
          title="Details"
          back={back}
          actions={
            <button type="button" className="icon-btn" aria-label="Open in browser" disabled={openInBrowser.isPending} onClick={() => openInBrowser.mutate()}>
              <Globe size={21} strokeWidth={1.5} aria-hidden="true" />
            </button>
          }
        />
      )}

      {!selected ? (
        <>
          <div className="detail__head">
            <CoverTile id={manga.id} sourceId={manga.sourceId} title={manga.title} coverUrl={manga.coverUrl} className="cv--lg" decorative />
            <div className="detail__meta">
              <h2 className="detail__title">{manga.title}</h2>
              {people ? <div className="detail__people">{people}</div> : null}
              <div className="chips">
                <Chip tone={status.tone}>{status.label}</Chip>
                {source ? <Chip tone="brand">{`${source.name} · ${languageTag(source.lang)}`}</Chip> : null}
              </div>
            </div>
          </div>

          <div className="detail__actions">
            <button type="button" className={`detail__act${manga.inLibrary ? ' detail__act--on' : ''}`} disabled={setInLibrary.isPending} onClick={() => void toggleLibrary()}>
              <Heart size={22} strokeWidth={1.5} fill={manga.inLibrary ? 'currentColor' : 'none'} aria-hidden="true" />
              {manga.inLibrary ? 'In library' : 'Add to library'}
            </button>
            {manga.inLibrary ? (
              <button type="button" className="detail__act" onClick={() => void openCategories()}>
                <FolderOpen size={22} strokeWidth={1.5} aria-hidden="true" />
                Categories
              </button>
            ) : null}
            <button type="button" className="detail__act" aria-label="Download chapters" onClick={() => setDownloadOpen(true)}>
              <Download size={22} strokeWidth={1.5} aria-hidden="true" />
              Download
            </button>
            <button type="button" className="detail__act" disabled={refresh.isPending} aria-busy={refresh.isPending ? true : undefined} onClick={() => refresh.mutate()}>
              {refresh.isPending ? <Loader size={22} decorative /> : <RefreshCw size={22} strokeWidth={1.5} aria-hidden="true" />}
              Refresh
            </button>
          </div>

          {verifying ? <VerifyingNote /> : null}
          {refresh.isError && refreshKind !== 'offline' && chapters.length === 0 ? (
            // Nothing to show yet: say what the source reported, or why the app refused its request.
            <SourceInlineError error={refresh.error} sourceId={detail.data.manga.sourceId} onRetry={() => refresh.mutate()} />
          ) : refresh.isError ? (
            <InlineError
              message={
                refreshKind === 'offline'
                  ? chapters.length === 0
                    ? "You're offline. Chapters will load when you are back online."
                    : "You're offline. The chapter list below is from your last refresh."
                  : 'Could not refresh. The chapter list below is unchanged.'
              }
              onRetry={() => refresh.mutate()}
            />
          ) : null}
          {openInBrowser.isError ? <InlineError message="This series has no web page to open." /> : null}
          {setInLibrary.isError ? <InlineError message="Could not update your library. Try again." /> : null}
          {refresh.isSuccess ? (
            <p className="detail__status" role="status">
              {refresh.data.newCount === 0 ? 'Up to date' : `${refresh.data.newCount} new chapter${refresh.data.newCount === 1 ? '' : 's'}`}
            </p>
          ) : null}

          {description ? <ExpandableText key={mangaId} text={description} className="detail__desc" /> : null}
          {manga.genres.length > 0 ? (
            <ul className="chips detail__genres">
              {manga.genres.map((g) => (
                <li key={g} className="chip">
                  {g}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}

      <div className="detail__count">
        <span>{chapterCount}</span>
        {!selected ? (
          <span className="detail__count-actions">
            {unread.length > 0 ? (
              <button type="button" className="icon-btn" aria-label="Mark all as read" disabled={actions.setRead.isPending} onClick={() => actions.setRead.mutate({ ids: unread.map((c) => c.id), read: true })}>
                <CheckCheck size={20} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" className="icon-btn" aria-label="Sort chapters" onClick={() => setSortOpen(true)}>
              <ArrowUpDown size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" aria-label="Select chapters" onClick={() => setSelected(new Set())}>
              <ListChecks size={20} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </span>
        ) : null}
      </div>
      {refresh.isPending && chapters.length === 0 ? (
        <Loading label="Loading chapters" />
      ) : (
        <ChapterList chapters={sorted} mangaId={mangaId} activity={activity} selected={selected} onToggle={toggle} onBeginSelection={(id) => setSelected(new Set([id]))} />
      )}

      {selected ? (
        <ChapterSelectionBar
          count={selected.size}
          allBookmarked={chosen.length > 0 && chosen.every((c) => c.bookmark)}
          busy={actions.setRead.isPending || actions.setBookmark.isPending}
          onRead={() => actions.setRead.mutate({ ids: [...selected], read: true }, finishSelection)}
          onUnread={() => actions.setRead.mutate({ ids: [...selected], read: false }, finishSelection)}
          // One chapter selected: every older chapter of the series (reading order is the reverse of the list, newest first).
          {...(selected.size === 1 ? { onPreviousRead: () => actions.setRead.mutate({ ids: olderThan([...selected][0] as number).map((c) => c.id), read: true }, finishSelection), previousDisabled: olderThan([...selected][0] as number).length === 0 } : {})}
          onBookmark={() => actions.setBookmark.mutate({ ids: [...selected], bookmark: !chosen.every((c) => c.bookmark) }, finishSelection)}
          onDownload={() => {
            setDownloadError(null);
            core.downloads.enqueue([...selected]).then(
              () => setSelected(null),
              (e: unknown) => setDownloadError(describeError(e)),
            );
          }}
        />
      ) : target ? (
        <Link to={mangaRoutes.read(mangaId, target.chapter.id)} state={FROM_SERIES} className="btn btn--primary sticky-cta">
          <Play size={18} strokeWidth={1.5} aria-hidden="true" />
          {target.fresh ? 'Start reading' : 'Resume'} {target.chapter.name}
        </Link>
      ) : null}

      {downloadError ? <InlineError message={downloadError} /> : null}
      {downloadOpen ? <DownloadSheet mangaTitle={manga.title} chapters={chapters} inQueue={inQueue} onClose={() => setDownloadOpen(false)} /> : null}
      {sortOpen ? <ChapterSortSheet options={sortOptions} value={sortInUse} onChange={setChapterSort} onClose={() => setSortOpen(false)} /> : null}

      {picker ? (
        <CategoryPickerSheet
          categories={picker}
          busy={setInLibrary.isPending}
          onClose={() => setPicker(null)}
          onCreate={createCategory}
          onConfirm={(ids) => setInLibrary.mutate({ value: true, categoryIds: ids.length > 0 ? ids : undefined }, { onSuccess: () => setPicker(null) })}
        />
      ) : null}

      {categoryEdit ? (
        <CategoryPickerSheet
          title="Categories"
          subtitle="Pick any number. None keeps it under All."
          confirmLabel="Save"
          categories={categoryEdit.categories}
          initial={categoryEdit.current}
          busy={setCategories.isPending}
          {...(setCategories.isError ? { error: 'The categories could not be saved. Try again.' } : {})}
          onClose={() => {
            setCategoryEdit(null);
            setCategories.reset();
          }}
          onCreate={createCategory}
          onConfirm={(ids) => setCategories.mutate(ids, { onSuccess: () => setCategoryEdit(null) })}
        />
      ) : null}
    </main>
  );
}
