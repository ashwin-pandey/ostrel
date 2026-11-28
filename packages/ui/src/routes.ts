/** The five top-level tabs, in tab-bar order. Hash/memory routing only: there is no server. */
export const routes = {
  library: '/library',
  updates: '/updates',
  history: '/history',
  browse: '/browse',
  more: '/more',
} as const;

export type RouteKey = keyof typeof routes;
