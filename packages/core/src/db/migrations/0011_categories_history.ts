import type { Migration } from '../migrate';

// Categories, their membership and reading history. `history.day` is the local calendar day number computed from
// ClockPort.now() and the device UTC offset when the row is recorded (one row per chapter per day).
export const categoriesAndHistory: Migration = {
  id: '0011_categories_history',
  statements: [
    `CREATE TABLE category (
       id INTEGER PRIMARY KEY,
       name TEXT NOT NULL UNIQUE,
       sort INTEGER NOT NULL,
       hidden INTEGER NOT NULL DEFAULT 0
     )`,
    `CREATE TABLE manga_category (
       manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
       category_id INTEGER NOT NULL REFERENCES category(id) ON DELETE CASCADE,
       PRIMARY KEY (manga_id, category_id)
     )`,
    'CREATE INDEX idx_manga_category_category ON manga_category(category_id)',
    `CREATE TABLE history (
       id INTEGER PRIMARY KEY,
       chapter_id INTEGER NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
       day INTEGER NOT NULL,
       read_at INTEGER NOT NULL,
       duration_s INTEGER NOT NULL DEFAULT 0,
       UNIQUE (chapter_id, day)
     )`,
    'CREATE INDEX idx_history_read_at ON history(read_at)',
  ],
};
