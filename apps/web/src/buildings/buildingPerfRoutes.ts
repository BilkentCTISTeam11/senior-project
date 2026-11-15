import type { RouteObject } from 'react-router';

/** P3-8a Rev 3 R3-9: the dev-only perf page. Kept in its own tiny module so a production build drops it with the guard in `router.tsx`. */
export const PERF_PATH = '/dev/building-perf';

/**
 * The route of `BuildingPerfPage`, lazy so three.js and the page stay out of the entry chunk. `router.tsx` spreads it only behind a literal
 * `import.meta.env.DEV ?`, which Vite replaces by `false` in every production build: this function and its `import()` are then unreferenced
 * and the page's chunk is not emitted.
 */
export const buildingPerfRoutes = (): RouteObject[] => [
  { path: PERF_PATH, lazy: async () => ({ Component: (await import('./BuildingPerfPage')).default }) },
];
