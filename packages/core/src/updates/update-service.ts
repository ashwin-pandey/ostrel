import type { MangaService, SettingsService, UpdateRunOptions, UpdateRunResult, UpdateService, UpdateStatus } from '../core-api';
import { classifyError } from '../library/connectivity';
import type { Ports } from '../ports';
import { createFeed } from './feed';
import { shouldCheck } from './policy';

const OPEN_INTERVAL_MS = 6 * 3_600_000;
const MAX_PARALLEL_SOURCES = 3;
const MAX_CONSECUTIVE_FAILURES = 3;
const BASE_DELAY_MS = 1_500;
const JITTER_MS = 1_000;

type Row = {
  id: number;
  source_id: number;
  status: Parameters<typeof shouldCheck>[0]['status'];
  last_checked_at: number | null;
  last_new_chapter_at: number | null;
  update_strategy: string;
  usable: number;
};

export type UpdateDeps = {
  settings: Pick<SettingsService, 'get' | 'set'>;
  manga: Pick<MangaService, 'refresh'>;
  /** True while a series is being refreshed by someone else (the user opening it); such a series is skipped. */
  isRefreshing?: (mangaId: number) => boolean;
  /** Jitter source in [0, 1); injectable for tests. */
  rng?: () => number;
};

/**
 * Library updates: which series to look at (the pure policy), in what order and how politely (a few sources at once,
 * one series at a time per source, a pause with jitter between them, a source given up on after three failures in
 * a row), and the Updates feed. Runs only when asked: the shell calls it when the app opens or the user pulls to refresh.
 */
export function createUpdateService(ports: Pick<Ports, 'db' | 'clock'>, deps: UpdateDeps): UpdateService {
  const { db, clock } = ports;
  const rng = deps.rng ?? Math.random;
  const feed = createFeed(ports, { settings: deps.settings });
  const listeners = new Set<(s: UpdateStatus) => void>();
  let status: UpdateStatus = { running: false, total: 0, done: 0, failed: 0 };
  let active: Promise<UpdateRunResult> | undefined;
  let controller: AbortController | undefined;

  const setStatus = (next: UpdateStatus) => {
    status = next;
    for (const fn of [...listeners]) {
      try {
        fn({ ...status });
      } catch {
        // a broken listener must not stop the run
      }
    }
  };

  async function candidates(opts: UpdateRunOptions): Promise<{ rows: Row[]; skipped: number }> {
    const where = ['m.in_library = 1'];
    const params: unknown[] = [];
    if (opts.categoryIds && opts.categoryIds.length > 0) {
      where.push(`m.id IN (SELECT manga_id FROM manga_category WHERE category_id IN (${opts.categoryIds.map(() => '?').join(',')}))`);
      params.push(...opts.categoryIds);
    }
    const rows = await db.query<Row>(
      `SELECT m.id AS id, m.source_id AS source_id, m.status AS status, m.last_checked_at AS last_checked_at, m.last_new_chapter_at AS last_new_chapter_at,
              m.update_strategy AS update_strategy, (p.enabled = 1 AND p.trusted_at IS NOT NULL AND COALESCE(r.key_changed, 0) = 0) AS usable
       FROM manga m JOIN source s ON s.id = m.source_id JOIN source_pkg p ON p.id = s.source_pkg_id LEFT JOIN repo r ON r.id = p.repo_id
       WHERE ${where.join(' AND ')}`,
      params,
    );
    const excluded = new Set(await deps.settings.get('updateExcludedCategoryIds'));
    const inExcluded = new Set<number>();
    if (excluded.size > 0) {
      const members = await db.query<{ manga_id: number; category_id: number }>('SELECT manga_id, category_id FROM manga_category');
      for (const m of members) if (excluded.has(m.category_id)) inExcluded.add(m.manga_id);
    }
    const skipCompleted = await deps.settings.get('updateSkipCompleted');
    const now = clock.now().getTime();
    const keep: Row[] = [];
    let skipped = 0;
    for (const r of rows) {
      const decision = shouldCheck(
        { status: r.status, lastCheckedAt: r.last_checked_at, lastNewChapterAt: r.last_new_chapter_at, sourceUsable: r.usable === 1, excludedCategory: inExcluded.has(r.id), skipCompleted },
        now,
        opts.trigger,
      );
      if (decision.check && r.update_strategy !== 'once') keep.push(r);
      else skipped++;
    }
    keep.sort((a, b) => (a.last_checked_at ?? -Infinity) - (b.last_checked_at ?? -Infinity) || a.id - b.id);
    return { rows: keep, skipped };
  }

  async function doRun(opts: UpdateRunOptions, own: AbortController): Promise<UpdateRunResult> {
    const startedAt = clock.now().getTime();
    if (opts.trigger === 'open') {
      const last = await deps.settings.get('lastUpdateRunAt');
      if (last !== null && last <= startedAt && startedAt - last < OPEN_INTERVAL_MS) return { checked: 0, skipped: 0, failed: 0, newChapters: 0, stoppedBy: 'done' };
    }

    const { rows: eligible, skipped: notEligible } = await candidates(opts);
    const chosen = opts.maxSeries !== undefined ? eligible.slice(0, Math.max(0, opts.maxSeries)) : eligible;
    const bySource = new Map<number, Row[]>();
    for (const r of chosen) bySource.set(r.source_id, [...(bySource.get(r.source_id) ?? []), r]);
    const groups = [...bySource.values()];

    const result: UpdateRunResult = { checked: 0, skipped: notEligible, failed: 0, newChapters: 0, stoppedBy: 'done' };
    setStatus({ running: true, total: chosen.length, done: 0, failed: 0 });
    const deadline = opts.budgetMs !== undefined ? startedAt + opts.budgetMs : null;
    let stop: UpdateRunResult['stoppedBy'] | null = null;
    const halt = (why: UpdateRunResult['stoppedBy']) => (stop ??= why);
    const finish = (failedNow: boolean) => setStatus({ ...status, done: status.done + 1, failed: status.failed + (failedNow ? 1 : 0) });

    async function runGroup(group: Row[]): Promise<void> {
      let consecutive = 0;
      for (let i = 0; i < group.length; i++) {
        const series = group[i] as Row;
        if (stop) return;
        if (own.signal.aborted) return void halt('cancelled');
        if (deadline !== null && clock.now().getTime() >= deadline) return void halt('budget');
        if (deps.isRefreshing?.(series.id)) {
          result.skipped++;
          finish(false);
        } else {
          try {
            const r = await deps.manga.refresh(series.id, { details: false, chapters: true });
            result.checked++;
            result.newChapters += r.newCount;
            consecutive = 0;
            finish(false);
          } catch (e) {
            result.failed++;
            finish(true);
            if (classifyError(e) === 'offline') return void halt('offline');
            if (++consecutive >= MAX_CONSECUTIVE_FAILURES) {
              const rest = group.length - i - 1;
              result.skipped += rest; // given up on for this run
              for (let k = 0; k < rest; k++) finish(false);
              return;
            }
          }
        }
        if (i < group.length - 1 && !stop) {
          try {
            await clock.sleep(BASE_DELAY_MS + Math.floor(rng() * JITTER_MS), own.signal);
          } catch {
            return void halt('cancelled');
          }
        }
      }
    }

    let next = 0;
    const worker = async () => {
      while (next < groups.length && !stop) await runGroup(groups[next++] as Row[]);
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_SOURCES, groups.length) }, worker));

    result.stoppedBy = stop ?? 'done';
    if (result.checked > 0) await deps.settings.set('lastUpdateRunAt', clock.now().getTime());
    return result;
  }

  return {
    run(opts = { trigger: 'open' }) {
      if (active) return active;
      const own = new AbortController();
      controller = own;
      opts.signal?.addEventListener('abort', () => own.abort(), { once: true });
      if (opts.signal?.aborted) own.abort();
      const run = doRun(opts, own).finally(() => {
        active = undefined;
        controller = undefined;
        setStatus({ ...status, running: false });
      });
      active = run;
      return run;
    },
    cancel: () => controller?.abort(),
    status: () => ({ ...status }),
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    feed: feed.feed,
  };
}
