import type { ProductDetail } from '@keyif/api-client';
import { originOf, parseWebToHost } from '../editor/bridge';

export function hasProduct3d(product: Pick<ProductDetail, 'asset'>): boolean {
  return !!(product.asset?.mobileGlbUrl || product.asset?.glbUrl);
}

export function productViewerUrl(
  webUrl: string,
  slug: string,
  appWeb: boolean,
  locale: string,
): string {
  return `${webUrl.replace(/\/+$/, '')}/embed/product/${encodeURIComponent(slug)}?host=${appWeb ? 'app-web' : 'app'}&lng=${locale.startsWith('en') ? 'en' : 'tr'}`;
}

export function viewerMessage(raw: unknown): 'ready' | 'error' | null {
  const message = parseWebToHost(raw);
  return message?.type === 'ready' || message?.type === 'error' ? message.type : null;
}

export function trustedViewerFrame(
  origin: string,
  source: unknown,
  frame: unknown,
  webUrl: string,
): boolean {
  return frame != null && source === frame && origin === originOf(webUrl);
}
