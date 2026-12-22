import { createBrowserRouter } from 'react-router';
import { buildingPerfRoutes } from './buildings/buildingPerfRoutes';
import { routesFor } from './routes';
import { currentSurface } from './surface/surface';

/**
 * One web deployable, three experiences separated by route and role (CON-17):
 *   /          end-user (guest-browsable, FR-ACC-07; vendor accounts are sent to /vendor)
 *   /vendor    vendor portal (VENDOR_USER)
 *   /admin     admin console (ADMIN)
 *
 * Which of them this host serves is its surface (src/surface/surface.ts, docs/architecture/subdomains-partner-admin.md).
 * With `VITE_SURFACE_HOSTS` unset, every host is `all` and gets all three, as before the split.
 */
export const surface = currentSurface();

export const router = createBrowserRouter([
  // LV-8i-1d: the render harness (real editor three components + the real render session, no API, no login). Dev server only.
  ...(import.meta.env.DEV
    ? [
        {
          path: '/dev/render-harness',
          lazy: async () => ({ Component: (await import('./dev/render-harness/RenderHarnessPage')).RenderHarnessPage }),
        },
        { path: '/dev/visual-eval', lazy: async () => ({ Component: (await import('./dev/visual-eval/VisualEvalPage')).VisualEvalPage }) },
      ]
    : []),
  // P3-8a R3-9: the building perf page (/dev/building-perf), development only. Keep the guard literal: Vite folds `import.meta.env.DEV`
  // to `false` in a production build, which drops the factory and the page's chunk (asserted by buildings/buildingPerfRoute.test.tsx).
  ...(import.meta.env.DEV ? buildingPerfRoutes() : []),
  ...routesFor(surface),
]);
