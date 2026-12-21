/** Read-only development bridge for public, unsigned catalogue geometry and its relative resources. */
export const CATALOGUE_CDN_ORIGIN = 'https://assets.renoda.app';
export const LOCAL_CATALOGUE_PREFIX = '/__renoda_catalogue';
const publicAssetPath = String.raw`/products/[a-zA-Z0-9_-]+/assets/[a-zA-Z0-9_.-]+\.(?:glb|bin|png|jpe?g|webp|ktx2)`;
export const localCatalogueProxyPattern = `^${LOCAL_CATALOGUE_PREFIX}${publicAssetPath}$`;
const assetPath = new RegExp(`^${publicAssetPath}$`);
export const localCatalogueEnabled = () => import.meta.env.DEV && import.meta.env.VITE_LOCAL_CATALOGUE_ASSETS === 'on';

export function localCatalogueAssetPath(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.origin !== CATALOGUE_CDN_ORIGIN || url.username || url.password || url.search || url.hash || !assetPath.test(url.pathname)) return null;
    return LOCAL_CATALOGUE_PREFIX + url.pathname;
  } catch {
    return null;
  }
}

export const catalogueUrlForBrowser = (url: string): string => localCatalogueEnabled() ? localCatalogueAssetPath(url) ?? url : url;
