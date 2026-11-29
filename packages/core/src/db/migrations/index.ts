import type { Migration } from '../migrate';
import { init } from './0001_init';
import { repoKeyAndContentType } from './0002_repo_key_and_content_type';
import { repoServedKey } from './0003_repo_served_key';
import { sourceState } from './0004_source_state';
import { library } from './0010_library';
import { categoriesAndHistory } from './0011_categories_history';
import { imageCache } from './0012_image_cache';
import { downloads } from './0020_downloads';
import { updates } from './0021_updates';
import { downloadPagesKey } from './0022_download_pages_key';
import { jvmSources } from './0030_jvm_sources';
import { strictMode } from './0031_strict_mode';

/** All migrations in ascending id order. */
export const MIGRATIONS: readonly Migration[] = [init, repoKeyAndContentType, repoServedKey, sourceState, library, categoriesAndHistory, imageCache, downloads, updates, downloadPagesKey, jvmSources, strictMode];
