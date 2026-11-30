/** The five top-level tabs, in tab-bar order. Hash/memory routing only: there is no server. */
export const routes = {
  library: '/library',
  updates: '/updates',
  history: '/history',
  browse: '/browse',
  more: '/more',
} as const;

export type RouteKey = keyof typeof routes;

/** Nested Browse screens (sources, repositories, adding a repository, one repository's packages). */
export const browseRoutes = {
  sources: '/browse',
  repositories: '/browse/repositories',
  add: '/browse/repositories/add',
  repo: (id: number) => `/browse/repositories/${id}`,
  search: '/browse/search',
  source: (id: number, tab: 'popular' | 'latest' = 'popular') => `/browse/source/${id}?tab=${tab}`,
  sourceSettings: (id: number) => `/browse/source/${id}/settings`,
} as const;

/** The More tab and what hangs off it. */
export const moreRoutes = {
  root: '/more',
  backup: '/more/backup',
  advanced: '/more/advanced',
  installStatus: '/more/advanced/install-status',
  extensionRuntime: '/more/advanced/extension-runtime',
  about: '/more/about',
  categories: '/more/categories',
  downloads: '/more/downloads',
  storage: '/more/storage',
} as const;

/** A series' own screen, and the reader for one of its chapters (the reader screen is built in the reader task). */
export const mangaRoutes = {
  detail: (id: number) => `/manga/${id}`,
  read: (mangaId: number, chapterId: number) => `/manga/${mangaId}/read/${chapterId}`,
} as const;
