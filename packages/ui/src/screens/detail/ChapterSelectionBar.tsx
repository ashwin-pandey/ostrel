import { Bookmark, Download, Eye, EyeOff } from 'lucide-react';

/**
 * The dark action bar of selection mode (mock 18). Download is shown but off: downloads are built with offline
 * reading, and a button that does nothing must not look available.
 */
export function ChapterSelectionBar({ count, allBookmarked, busy, onRead, onUnread, onBookmark }: { count: number; allBookmarked: boolean; busy: boolean; onRead: () => void; onUnread: () => void; onBookmark: () => void }) {
  const off = busy || count === 0;
  return (
    <div className="actbar" role="toolbar" aria-label="Chapter actions">
      <button type="button" disabled={off} onClick={onRead}>
        <Eye size={22} strokeWidth={1.5} aria-hidden="true" />
        Mark read
      </button>
      <button type="button" disabled={off} onClick={onUnread}>
        <EyeOff size={22} strokeWidth={1.5} aria-hidden="true" />
        Unread
      </button>
      <button type="button" disabled title="Downloads arrive with offline reading">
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
