import { Bookmark, CircleAlert, CircleCheck, Clock } from 'lucide-react';
import { useEffect, useRef, type MouseEvent } from 'react';
import type { Chapter } from '@ostrel/core';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { formatAgo } from '../../lib/format';
import { useScrollVirtualizer } from '../../lib/use-scroll-virtualizer';
import { FROM_SERIES } from '../reader/navigation';
import { mangaRoutes } from '../../routes';

const ROW_HEIGHT = 60;
const LONG_PRESS_MS = 500;

/**
 * The chapter list (mocks 17 and 18), windowed so a series with thousands of chapters stays light. A long press
 * starts selection mode; in selection mode a row is a checkbox and a tap toggles it.
 */
export type DownloadActivity = ReadonlyMap<number, 'queued' | 'running' | 'failed'>;

export function ChapterList({ chapters, mangaId, selected, activity, onToggle, onBeginSelection }: { chapters: Chapter[]; mangaId: number; selected: ReadonlySet<number> | null; activity?: DownloadActivity; onToggle: (id: number) => void; onBeginSelection: (id: number) => void }) {
  const { ref, scrollMargin, virtual } = useScrollVirtualizer(chapters.length, ROW_HEIGHT);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swallowClick = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);

  const now = Date.now();
  return (
    <ul ref={ref} className="chapter-list" style={{ height: virtual.getTotalSize() }}>
      {virtual.getVirtualItems().map((row) => {
        const c = chapters[row.index]!;
        const checked = selected?.has(c.id) ?? false;
        const cls = `crow${c.read ? ' crow--read' : ''}${checked ? ' crow--sel' : ''}`;
        const style = { transform: `translateY(${row.start - scrollMargin}px)` };
        const sub = [c.scanlator, c.uploadedAt !== null ? formatAgo(now, c.uploadedAt) : null, c.missing ? 'No longer on the source' : null].filter(Boolean).join(' · ');
        const body = (
          <>
            <span className="t">
              {c.name}
              {c.lastPageRead > 0 ? <span className="crow__page"> · page {c.lastPageRead + 1}</span> : null}
            </span>
            {sub ? <span className="s">{sub}</span> : null}
          </>
        );
        const marks = (
          <span className="crow__marks">
            {c.bookmark ? <Bookmark size={18} strokeWidth={1.5} fill="currentColor" role="img" aria-label="Bookmarked" /> : null}
            {activity?.get(c.id) === 'running' ? <Loader size={18} label="Downloading" /> : null}
            {activity?.get(c.id) === 'queued' ? <Clock size={18} strokeWidth={1.5} role="img" aria-label="Queued for download" /> : null}
            {activity?.get(c.id) === 'failed' ? <CircleAlert size={18} strokeWidth={1.5} role="img" aria-label="Download failed" style={{ color: 'var(--rust-600)' }} /> : null}
            {c.downloaded ? <CircleCheck size={20} strokeWidth={1.5} role="img" aria-label="Downloaded" style={{ color: 'var(--leaf-500)' }} /> : null}
          </span>
        );
        if (selected) {
          return (
            <li key={row.key} data-index={row.index} ref={virtual.measureElement} className={cls} style={style}>
              <label className="crow__main crow__check">
                <input type="checkbox" checked={checked} onChange={() => onToggle(c.id)} />
                <span className="crow__text">{body}</span>
              </label>
              {marks}
            </li>
          );
        }
        const onClick = (e: MouseEvent) => {
          if (swallowClick.current) {
            swallowClick.current = false;
            e.preventDefault();
          }
        };
        return (
          <li
            key={row.key}
            data-index={row.index}
            ref={virtual.measureElement}
            className={cls}
            style={style}
            onPointerDown={() => {
              swallowClick.current = false;
              clear();
              timer.current = setTimeout(() => {
                timer.current = null;
                swallowClick.current = true;
                onBeginSelection(c.id);
              }, LONG_PRESS_MS);
            }}
            onPointerUp={clear}
            onPointerCancel={clear}
            onPointerLeave={clear}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Link to={mangaRoutes.read(mangaId, c.id)} state={FROM_SERIES} className="crow__main" onClick={onClick}>
              <span className="crow__text">{body}</span>
            </Link>
            {marks}
          </li>
        );
      })}
    </ul>
  );
}
