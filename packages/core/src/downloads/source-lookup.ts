import type { DbPort } from '../ports';

export type SourceEntry = { id: number; name: string };

/** What the download service needs to know about sources. Kept apart so tests and core.ts can supply it. */
export type SourceLookup = {
  entry(sourceId: number): Promise<SourceEntry>;
  /** Enabled, trusted, and its repository's signing key has not changed (the same rule the invoker and image loader apply). */
  isUsable(sourceId: number): Promise<boolean>;
};

export function createSourceLookup(db: Pick<DbPort, 'query'>): SourceLookup {
  return {
    async entry(sourceId) {
      const [row] = await db.query<{ id: number; name: string }>('SELECT id, name FROM source WHERE id = ?', [sourceId]);
      if (!row) throw new Error(`source ${sourceId} not found`);
      return row;
    },
    async isUsable(sourceId) {
      const [row] = await db.query<{ enabled: number; trusted_at: number | null; key_changed: number }>(
        'SELECT p.enabled AS enabled, p.trusted_at AS trusted_at, COALESCE(r.key_changed, 0) AS key_changed FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id LEFT JOIN repo r ON r.id = p.repo_id WHERE s.id = ?',
        [sourceId],
      );
      return row !== undefined && row.enabled === 1 && row.trusted_at !== null && row.key_changed === 0;
    },
  };
}
