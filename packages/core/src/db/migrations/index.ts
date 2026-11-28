import type { Migration } from '../migrate';
import { init } from './0001_init';
import { repoKeyAndContentType } from './0002_repo_key_and_content_type';
import { repoServedKey } from './0003_repo_served_key';

/** All migrations in ascending id order. */
export const MIGRATIONS: readonly Migration[] = [init, repoKeyAndContentType, repoServedKey];
