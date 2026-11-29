import type { Chapter } from '@ostrel/core';

export type DownloadChoice = { key: 'next' | 'next5' | 'next10' | 'unread' | 'all'; label: string; ids: number[] };

/**
 * What each choice of the download sheet means for one series. Chapters are taken in reading order (oldest first;
 * position 0 is the newest). A chapter that is already downloaded or already in the queue is never taken twice, so the
 * ids returned are exactly what would be added. "Next" counts from the oldest unread chapter.
 */
export function downloadChoices(chapters: Pick<Chapter, 'id' | 'position' | 'read' | 'downloaded'>[], inQueue: ReadonlySet<number>): DownloadChoice[] {
  const inOrder = [...chapters].sort((a, b) => b.position - a.position).filter((c) => !c.downloaded && !inQueue.has(c.id));
  const unread = inOrder.filter((c) => !c.read);
  const ids = (list: { id: number }[]) => list.map((c) => c.id);
  const all: DownloadChoice[] = [
    { key: 'next', label: 'Next chapter', ids: ids(unread.slice(0, 1)) },
    { key: 'next5', label: 'Next 5 chapters', ids: ids(unread.slice(0, 5)) },
    { key: 'next10', label: 'Next 10 chapters', ids: ids(unread.slice(0, 10)) },
    { key: 'unread', label: 'All unread', ids: ids(unread) },
    { key: 'all', label: 'All', ids: ids(inOrder) },
  ];
  return all.filter((c) => c.ids.length > 0);
}
