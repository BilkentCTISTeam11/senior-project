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

/** F15: only an explicit `false` hides the contact action. */
export const canInquire = (product: { vendor: { contactPrefs?: { inquiry?: boolean } | null } }) => product.vendor.contactPrefs?.inquiry !== false;
