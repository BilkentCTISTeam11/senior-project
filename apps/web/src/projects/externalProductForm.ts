import type { ExternalAnchor, ExternalKind, ExternalProduct, ExternalProductBody } from './externalProducts.api';

/** PRO-V1-8: the text form of an external product (sizes in centimetres) and its limits, the same as the API's. */
export interface ExternalProductForm {
  name: string;
  kind: ExternalKind;
  anchor: ExternalAnchor;
  width: string;
  depth: string;
  height: string;
  price: string;
  supplierName: string;
  link: string;
}
export const emptyForm: ExternalProductForm = { name: '', kind: 'GENERAL', anchor: 'FLOOR', width: '', depth: '', height: '', price: '', supplierName: '', link: '' };

export const NAME_MAX = 160;
export const SUPPLIER_MAX = 120;
const LINK_MAX = 2000;
const MAX_SIDE_CM = 1000;
const MAX_HEIGHT_CM = 600;
const MAX_PRICE = 100_000_000;

/**
 * A typed amount or size: "45.999" and "1.250,50" (dots group thousands), "1250.5". Null for anything else, more than two decimals or a
 * negative number, so "0.955" is an error and never 955.
 */
export function parseAmount(raw: string): number | null {
  const text = raw.trim();
  const plain = /^[1-9]\d{0,2}(\.\d{3})+(,\d{1,2})?$/.test(text) ? text.replaceAll('.', '').replace(',', '.') : text.replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}

/** The address only when a browser may open it as a web page. */
export function webLink(link: string | null): string | null {
  if (!link) return null;
  try {
    return ['http:', 'https:'].includes(new URL(link).protocol) ? link : null;
  } catch {
    return null;
  }
}

/** Metres from typed centimetres, or null outside 1 cm … max. */
function metres(text: string, maxCm: number): number | null {
  const cm = parseAmount(text);
  return cm === null || cm < 1 || cm > maxCm ? null : Math.round(cm * 10) / 1000;
}

export function readForm(form: ExternalProductForm): { body: ExternalProductBody | null; errors: Partial<Record<keyof ExternalProductForm, true>> } {
  const errors: Partial<Record<keyof ExternalProductForm, true>> = {};
  const name = form.name.trim();
  if (!name) errors.name = true;
  const width = metres(form.width, MAX_SIDE_CM);
  const depth = metres(form.depth, MAX_SIDE_CM);
  const height = metres(form.height, MAX_HEIGHT_CM);
  if (width === null) errors.width = true;
  if (depth === null) errors.depth = true;
  if (height === null) errors.height = true;
  const price = form.price.trim() ? parseAmount(form.price) : null;
  if (form.price.trim() && (price === null || price > MAX_PRICE)) errors.price = true;
  const supplierName = form.supplierName.trim() || null;
  if (supplierName && [...supplierName].length < 2) errors.supplierName = true;
  const typed = form.link.trim();
  const link = typed && !/^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed) ? `https://${typed}` : typed || null;
  if (link && (!webLink(link) || link.length > LINK_MAX)) errors.link = true;
  if (width === null || depth === null || height === null || Object.keys(errors).length > 0) return { body: null, errors };
  const anchor = form.kind === 'GENERAL' ? form.anchor : 'FLOOR';
  return { body: { name, kind: form.kind, anchor, width, depth, height, price, supplierName, link }, errors };
}

/** Rounded to a tenth of a centimetre (the stored millimetre), so 0.955 m does not read 95.49999. */
export const toCm = (value: number): number => Math.round(value * 1000) / 10;
const decimal = (value: number) => String(value).replace('.', ',');

export const formOf = (p: ExternalProduct): ExternalProductForm => ({
  name: p.name,
  kind: p.kind,
  anchor: p.anchor,
  width: decimal(toCm(p.width)),
  depth: decimal(toCm(p.depth)),
  height: decimal(toCm(p.height)),
  price: p.price === null ? '' : decimal(p.price),
  supplierName: p.supplierName ?? '',
  link: p.link ?? '',
});
