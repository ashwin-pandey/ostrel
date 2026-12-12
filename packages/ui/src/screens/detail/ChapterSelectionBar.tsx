import { Bookmark, CheckCheck, Download, Eye, EyeOff } from 'lucide-react';

/** The dark action bar of selection mode (mock 18). Download queues the selected chapters. */
export function ChapterSelectionBar({ count, allBookmarked, busy, onRead, onUnread, onBookmark, onDownload, onPreviousRead, previousDisabled = false }: { count: number; allBookmarked: boolean; busy: boolean; onRead: () => void; onUnread: () => void; onBookmark: () => void; onDownload: () => void; onPreviousRead?: () => void; previousDisabled?: boolean }) {
  const off = busy || count === 0;
  return (
    <div className="actbar" role="toolbar" aria-label="Chapter actions">
      <button type="button" disabled={off} onClick={onRead}>
        <Eye size={22} strokeWidth={1.5} aria-hidden="true" />
        Mark read
      </button>
      {onPreviousRead ? (
        <button type="button" disabled={off || previousDisabled} onClick={onPreviousRead}>
          <CheckCheck size={22} strokeWidth={1.5} aria-hidden="true" />
          Mark previous as read
        </button>
      ) : null}
      <button type="button" disabled={off} onClick={onUnread}>
        <EyeOff size={22} strokeWidth={1.5} aria-hidden="true" />
        Unread
      </button>
      <button type="button" disabled={off} onClick={onDownload}>
        <Download size={22} strokeWidth={1.5} aria-hidden="true" />
        Download
      </button>
      <button type="button" disabled={off} onClick={onBookmark}>
        <Bookmark size={22} strokeWidth={1.5} aria-hidden="true" />
        {allBookmarked ? 'Remove bookmark' : 'Bookmark'}
      </button>
    </div>
  );
}
