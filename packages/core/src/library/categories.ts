import type { Category, CategoryService } from '../core-api';
import type { Ports } from '../ports';
import { CategoryExistsError, CategoryNameError, CategoryNotFoundError, InvalidCategoryOrderError } from './errors';

type CategoryRow = { id: number; name: string; sort: number; hidden: number };

const toCategory = (r: CategoryRow): Category => ({ id: r.id, name: r.name, sort: r.sort, hidden: r.hidden === 1 });

const ALL = 'SELECT id, name, sort, hidden FROM category ORDER BY sort, id';

/** Categories are their own Core namespace (core.categories). Deleting one never deletes its series. */
export function createCategoryService(ports: Pick<Ports, 'db'>): CategoryService {
  const { db } = ports;

  const cleanName = (raw: string): string => {
    const name = raw.trim();
    if (name === '') throw new CategoryNameError();
    return name;
  };

  return {
    async list() {
      return (await db.query<CategoryRow>(ALL)).map(toCategory);
    },

    create: (raw) =>
      db.transaction(async (tx) => {
        const name = cleanName(raw);
        const rows = await tx.query<CategoryRow>(ALL);
        if (rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) throw new CategoryExistsError(name);
        const sort = rows.reduce((max, r) => Math.max(max, r.sort), -1) + 1;
        await tx.exec('INSERT INTO category(name, sort, hidden) VALUES (?, ?, 0)', [name, sort]);
        const [created] = await tx.query<CategoryRow>('SELECT id, name, sort, hidden FROM category WHERE name = ?', [name]);
        return toCategory(created as CategoryRow);
      }),

    rename: (id, raw) =>
      db.transaction(async (tx) => {
        const name = cleanName(raw);
        const rows = await tx.query<CategoryRow>(ALL);
        if (!rows.some((r) => r.id === id)) throw new CategoryNotFoundError(id);
        if (rows.some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) throw new CategoryExistsError(name);
        await tx.exec('UPDATE category SET name = ? WHERE id = ?', [name, id]);
      }),

    reorder: (ids) =>
      db.transaction(async (tx) => {
        const known = (await tx.query<{ id: number }>('SELECT id FROM category')).map((r) => r.id);
        const given = new Set(ids);
        if (given.size !== ids.length || ids.length !== known.length || !known.every((id) => given.has(id))) throw new InvalidCategoryOrderError();
        for (const [i, id] of ids.entries()) await tx.exec('UPDATE category SET sort = ? WHERE id = ?', [i, id]);
      }),

    setHidden: (id, hidden) =>
      db.transaction(async (tx) => {
        if ((await tx.query('SELECT 1 FROM category WHERE id = ?', [id])).length === 0) throw new CategoryNotFoundError(id);
        await tx.exec('UPDATE category SET hidden = ? WHERE id = ?', [hidden ? 1 : 0, id]);
      }),

    remove: (id) =>
      db.transaction(async (tx) => {
        if ((await tx.query('SELECT 1 FROM category WHERE id = ?', [id])).length === 0) throw new CategoryNotFoundError(id);
        await tx.exec('DELETE FROM category WHERE id = ?', [id]); // manga_category rows cascade; series stay
      }),
  };
}
