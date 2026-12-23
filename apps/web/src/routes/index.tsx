import type { RouteObject } from 'react-router';
import { NotFoundPage } from '../pages/NotFoundPage';
import type { Surface } from '../surface/surface';
import { adminHostRoutes, adminPanelRoute } from './admin';
import { authRoutes } from './auth';
import { consumerRoutes } from './consumer';
import { privacyRoutes, publicRoutes } from './embed';
import { partnerHomeRoutes, vendorModelPreviewRoute, vendorPanelRoute } from './partner';

/**
 * The route table of a surface (subdomains-partner-admin.md 2.2, 2.4; phase P1). Development-only routes are added by
 * `router.tsx`. `all` is the single-origin app exactly as before the split; it is what every host gets while
 * `VITE_SURFACE_HOSTS` is unset.
 *
 * - `consumer`: storefront, rooms, editor, consumer auth pages, share, privacy, embeds. No vendor or admin pages.
 * - `partner`: the vendor landing at `/`, vendor auth pages (application, its `/register` alias, invite), the vendor
 *   portal, privacy. Nothing of the storefront.
 * - `admin`: admin sign-in and password pages, the admin invite, the admin console.
 * - `app` (the phone's host): everything, as today, but the two panels only inside the app (`embeddedOnly`).
 *
 * A path a surface does not serve falls through to the not-found page (on `consumer`/`app`/`all` the one inside the app
 * shell). Caddy answers 404 for those paths before the shell is served (P4), so both layers agree.
 */
export function routesFor(surface: Surface): RouteObject[] {
  switch (surface) {
    case 'all':
      return [...publicRoutes(), ...consumerRoutes(), authRoutes('all'), vendorModelPreviewRoute(), vendorPanelRoute(), adminPanelRoute()];
    case 'app':
      return [
        ...publicRoutes(),
        ...consumerRoutes(),
        authRoutes('app'),
        vendorModelPreviewRoute({ embeddedOnly: true }),
        vendorPanelRoute({ embeddedOnly: true }),
        adminPanelRoute({ embeddedOnly: true }),
      ];
    case 'consumer':
      return [...publicRoutes(), ...consumerRoutes(), authRoutes('consumer')];
    case 'partner':
      return [...partnerHomeRoutes(), ...privacyRoutes(), authRoutes('partner'), vendorModelPreviewRoute(), vendorPanelRoute(), notFoundRoute()];
    case 'admin':
      // P6: the admin host's own sign-in, password and invite pages, and `/` → `/admin`.
      return [...adminHostRoutes(), adminPanelRoute(), notFoundRoute()];
  }
}

/** The surfaces without the app shell need their own catch-all. */
function notFoundRoute(): RouteObject {
  return { path: '*', Component: NotFoundPage };
}
