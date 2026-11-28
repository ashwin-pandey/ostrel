import type { Migration } from '../migrate';
import { init } from './0001_init';
import { repoKeyAndContentType } from './0002_repo_key_and_content_type';
import { library } from './0010_library';
import { categoriesAndHistory } from './0011_categories_history';

/** All migrations in ascending id order. */
export const MIGRATIONS: readonly Migration[] = [init, repoKeyAndContentType, library, categoriesAndHistory];
