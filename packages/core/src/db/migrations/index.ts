import type { Migration } from '../migrate';
import { init } from './0001_init';

/** All migrations in ascending id order. */
export const MIGRATIONS: readonly Migration[] = [init];
