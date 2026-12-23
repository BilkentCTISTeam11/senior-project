import { publicContactPrefs } from '../catalog/contact-prefs';
import type { DisplayOnlyInput } from '../catalog/display-only';
import { canOfferSamples } from '../catalog/sample-offer';
import type { ProductKind } from '../generated/prisma/client';
import { MAX_BODY } from './quote-request.snapshot';

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 5): the pure part of a sample request. No database, and nothing
 * here ever sees the delivery address.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The text about the delivery address the form shows. The server accepts only this version; a new text gets the next number. */
export const SAMPLE_NOTICE_VERSION = 1;
export const MAX_SAMPLES_PER_REQUEST = 20;
/** Abuse guards, not plan quotas. Cancelled requests count. */
export const MAX_SAMPLES_PER_DAY = 40;
export const MAX_REQUESTS_PER_VENDOR_PER_DAY = 3;
export const LIMIT_WINDOW_MS = DAY;
/** After a vendor sent a sample, the same person cannot ask for the same product and variant for this long. */
export const REPEAT_AFTER_SENT_MS = 30 * DAY;
/** An open request ends, and its address goes, at the latest after this. */
export const SAMPLE_LIFETIME_MS = 90 * DAY;

export const SAMPLE_REFUSALS = [
  'PRODUCT_UNAVAILABLE',
  'NO_SAMPLES',
  'VARIANT_UNAVAILABLE',
  'INQUIRY_DISABLED',
  'ALREADY_REQUESTED',
  'VENDOR_LIMIT',
] as const;
export type SampleRefusal = (typeof SAMPLE_REFUSALS)[number];

export interface SampleLine {
  productId: string;
  variantId: string | null;
}

export interface RuleProduct extends DisplayOnlyInput {
  id: string;
  name: string;
  sku: string | null;
  kind: ProductKind;
  isBundle: boolean;
  offersSamples: boolean;
  vendorId: string;
  vendor: { slug: string; companyName: string; contactPrefs: unknown };
  variants: { id: string; name: string; sku: string | null; available: boolean }[];
}

export interface SampleHistory {
  /** `lineKey`s this person cannot ask for again now. */
  blocked: ReadonlySet<string>;
  /** Requests of this person to each vendor in the last 24 hours. */
  requestsToVendor: ReadonlyMap<string, number>;
}

export interface SampleItem extends SampleLine {
  productName: string;
  variantName: string | null;
  sku: string | null;
  kind: ProductKind;
}

export const lineKey = (l: { productId: string | null; variantId: string | null }): string =>
  `${l.productId ?? ''}|${l.variantId ?? ''}`;

/** `product` is undefined when it is unknown or not public: one answer for every such case. */
export function refusalOf(
  product: RuleProduct | undefined,
  line: SampleLine,
  history: SampleHistory,
): SampleRefusal | null {
  if (!product) return 'PRODUCT_UNAVAILABLE';
  if (!canOfferSamples(product)) return 'NO_SAMPLES';
  if (line.variantId && !product.variants.some((v) => v.id === line.variantId && v.available))
    return 'VARIANT_UNAVAILABLE';
  if (!publicContactPrefs(product.vendor.contactPrefs).inquiry) return 'INQUIRY_DISABLED';
  if (history.blocked.has(lineKey(line))) return 'ALREADY_REQUESTED';
  if ((history.requestsToVendor.get(product.vendorId) ?? 0) >= MAX_REQUESTS_PER_VENDOR_PER_DAY)
    return 'VENDOR_LIMIT';
  return null;
}

/** One entry per vendor, in first-seen order. Every line's product must be in `products`. */
export function linesByVendor(
  lines: readonly SampleLine[],
  products: ReadonlyMap<string, RuleProduct>,
): { vendorId: string; items: SampleItem[] }[] {
  const vendors = new Map<string, SampleItem[]>();
  for (const line of lines) {
    const p = products.get(line.productId)!;
    const variant = line.variantId ? p.variants.find((v) => v.id === line.variantId) : undefined;
    const items = vendors.get(p.vendorId) ?? [];
    items.push({
      productId: p.id,
      variantId: line.variantId,
      productName: p.name,
      variantName: variant?.name ?? null,
      sku: variant?.sku ?? p.sku,
      kind: p.kind,
    });
    vendors.set(p.vendorId, items);
  }
  return [...vendors].map(([vendorId, items]) => ({ vendorId, items }));
}

export function sameLines(
  a: readonly { productId: string | null; variantId: string | null }[],
  b: readonly { productId: string | null; variantId: string | null }[],
): boolean {
  const keys = new Set(a.map(lineKey));
  return a.length === b.length && b.every((l) => keys.has(lineKey(l)));
}

const HEAD = 'Merhaba, aşağıdaki ürünlerden numune rica ediyorum:';
const TAIL = 'Teslimat adresi, Renoda satıcı panelinde bu talebin içinde görünür.';

/** The vendor's first message, in Turkish. It says where the delivery address is and never holds it: it also goes out by mail. */
export function sampleBody(
  items: readonly { productName: string; variantName: string | null }[],
): string {
  const lines = items.map((i) => `- ${i.productName}${i.variantName ? ` (${i.variantName})` : ''}`);
  for (let shown = lines.length; shown >= 0; shown--) {
    const more =
      shown < lines.length ? [`+${lines.length - shown} ürün daha bu talebin listesinde.`] : [];
    const body = `${HEAD}\n\n${[...lines.slice(0, shown), ...more].join('\n')}\n\n${TAIL}`;
    if (body.length <= MAX_BODY) return body;
  }
  return `${HEAD}\n\n${TAIL}`;
}

/** What the other side reads when a person closes a request. Every other outcome is silent. */
export const SAMPLE_MESSAGES = {
  SENT: 'Numuneler gönderildi.',
  DECLINED: 'Bu numuneleri gönderemiyoruz.',
  CANCELLED: 'Numune talebini iptal ettim.',
} as const;

/** What a log line may say about an error: its code or its kind, never its text, which can quote what it was about. */
export function errorCode(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return (
    [code, name].find(
      (v): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(v),
    ) ?? 'unknown'
  );
}
