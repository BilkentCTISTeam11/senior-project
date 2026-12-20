import type { RouteObject } from 'react-router';
import { PrivacyPage } from '../pages/legal/PrivacyPage';
import { ProjectSharePage } from '../pages/ProjectSharePage';
import { SharePage } from '../pages/SharePage';

/** The public privacy notice (M9-3 §6): outside the app shell, the phone opens it without signing in. */
export function privacyRoutes(): RouteObject[] {
  return [
    { path: '/privacy', Component: PrivacyPage },
    { path: '/privacy/v/:version', Component: PrivacyPage },
    // The terms of use (App Store 1.2): same page, another document.
    ...['/terms', '/terms/v/:version'].map((path) => ({
      path,
      Component: () => <PrivacyPage type="TERMS" basePath="/terms" />,
    })),
  ];
}

/** Share links, the privacy notice and the pages the phone's WebView embeds; all outside the app shell. */
export function publicRoutes(): RouteObject[] {
  return [
    { path: '/share/:token', Component: SharePage },
    // PRO-V1-2: the client's read-only project view.
    { path: '/share/project/:token', Component: ProjectSharePage },
    ...privacyRoutes(),
    {
      path: '/embed/product/:slug',
      lazy: async () => ({
        Component: (await import('../pages/ProductPreviewPage')).ProductPreviewPage,
      }),
    },
    // MOD-3a: the standalone modular sofa configurator (web, and the WebView in the app).
    ...['/configure/:systemSlug', '/embed/configure/:systemSlug'].map((path) => ({
      path,
      lazy: async () => ({ Component: (await import('../configurator/ConfiguratorPage')).ConfiguratorPage }),
    })),
    {
      path: '/embed/home/:id',
      lazy: async () => {
        const { EmbedHomeView } = await import('../embed/EmbedHomeView');
        return { Component: EmbedHomeView };
      },
    },
    // P3-8a R3-8: the read-only 3D building view in the phone's WebView (outside the app it redirects to /buildings/:id).
    {
      path: '/embed/building/:id',
      lazy: async () => {
        const { EmbedBuildingView } = await import('../embed/EmbedBuildingView');
        return { Component: EmbedBuildingView };
      },
    },
  ];
}
