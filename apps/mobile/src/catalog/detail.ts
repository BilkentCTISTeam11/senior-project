import type { ProductDetail } from '@keyif/api-client';
import { WEB_URL } from '../config';

export function dimensions(product: Pick<ProductDetail, 'width' | 'depth' | 'height'>, locale: string) {
  const number = (metres: number) => new Intl.NumberFormat(locale.startsWith('tr') ? 'tr-TR' : 'en-US', { maximumFractionDigits: 1 }).format(metres * 100);
  return `${number(product.width)} × ${number(product.depth)} × ${number(product.height)} cm`;
}

export function rating(score: number, count: number, locale: string) {
  if (!count) return '';
  if (count < 3) return `(${count})`;
  return `★ ${new Intl.NumberFormat(locale.startsWith('tr') ? 'tr-TR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(score)} (${count})`;
}

export const variantPrice = (base: number, delta?: number) => base + (delta ?? 0);
export const productShareUrl = (slug: string) => `${WEB_URL.replace(/\/$/, '')}/p/${encodeURIComponent(slug)}`;

/**
 * F15: only an explicit `false` hides the contact action. S5: a display product (Renoda Açık Katalog / ABO) is never
 * inquired about, so `displayOnly` is required and hides it too.
 */
export const canInquire = (product: { displayOnly: boolean; vendor: { contactPrefs?: { inquiry?: boolean } | null } }) =>
  !product.displayOnly && product.vendor.contactPrefs?.inquiry !== false;

/** CV2-16b1a: a SURFACE detail's price unit (per m² or per litre); null for an object. */
export const detailPriceUnit = (product: Pick<ProductDetail, 'kind' | 'surface'>) =>
  product.kind === 'SURFACE' ? (product.surface?.priceUnit ?? null) : null;
