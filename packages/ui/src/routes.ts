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
} as const;

/** The More tab and what hangs off it. */
export const moreRoutes = {
  root: '/more',
  backup: '/more/backup',
  advanced: '/more/advanced',
  installStatus: '/more/advanced/install-status',
  about: '/more/about',
} as const;
