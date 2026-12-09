import { ApiError, type OpenThreadInput, type ThreadDetail } from '@keyif/api-client';

/** `acceptsInquiries` comes from `GET /designs/:id` (F15); a missing flag (older API) means the vendor accepts. */
export type DesignVendor = { vendorId: string; companyName: string; itemCount: number; subtotal: number; acceptsInquiries?: boolean };
export const acceptsInquiries = (vendor: Pick<DesignVendor, 'acceptsInquiries'>) => vendor.acceptsInquiries !== false;
export type DesignLine = { productId: string; name: string; variantName: string | null; unitPrice: number; vendorId?: string };
export type Snapshot = { total: number; currency: string; vendors: DesignVendor[]; lines: DesignLine[]; roomName?: string; version?: number; capturedAt?: string; otherVendorCount?: number };
export function parseSnapshot(value: unknown): Snapshot | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (typeof s.total !== 'number' || typeof s.currency !== 'string' || !/^[A-Z]{3}$/.test(s.currency) || !Array.isArray(s.vendors)) return null;
  return {
    total: s.total, currency: s.currency,
    vendors: s.vendors.filter((v): v is DesignVendor => !!v && typeof v.vendorId === 'string' && typeof v.companyName === 'string' && typeof v.itemCount === 'number' && typeof v.subtotal === 'number'),
    lines: Array.isArray(s.lines) ? s.lines.filter((l): l is DesignLine => !!l && typeof l.productId === 'string' && typeof l.name === 'string' && typeof l.unitPrice === 'number' && (l.vendorId === undefined || typeof l.vendorId === 'string')) : [],
    otherVendorCount: typeof s.otherVendorCount === 'number' && Number.isSafeInteger(s.otherVendorCount) && s.otherVendorCount >= 0 ? s.otherVendorCount : undefined,
    roomName: typeof s.roomName === 'string' ? s.roomName : undefined,
    version: typeof s.version === 'number' ? s.version : undefined,
    capturedAt: typeof s.capturedAt === 'string' ? s.capturedAt : undefined,
  };
}
export const toggleVendor = (selected: string[], id: string) => selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id];
export type SendResult = { vendorId: string; threadId?: string; failed?: boolean; permanent?: boolean; skipped?: boolean };
// Retain successful sends across retries; never resend to a vendor that already received this inquiry.
export async function sendDesignInquiries(vendors: string[], body: string, designId: string, previous: SendResult[], open: (input: OpenThreadInput) => Promise<ThreadDetail>, progress: (results: SendResult[]) => void, onStart?: (vendorId: string) => void, shouldContinue: () => boolean = () => true) {
  let results = [...previous];
  for (const vendorId of vendors) {
    if (!shouldContinue()) break;
    if (results.some((r) => r.vendorId === vendorId && (r.threadId || r.permanent))) continue;
    onStart?.(vendorId);
    let result: SendResult;
    try { const detail = await open({ vendorId, body, designId }); result = { vendorId, threadId: detail.thread.id }; }
    catch (error) {
      // F15: the vendor switched inquiries off after the screen loaded; skip it and carry on with the others.
      // S5: a display-only catalogue vendor (VENDOR_DISPLAY_ONLY), or a design whose lines for this vendor hold a display product
      // (PRODUCT_DISPLAY_ONLY), is skipped the same way.
      if (error instanceof ApiError && ['INQUIRY_DISABLED', 'VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY'].includes(error.code ?? '')) { results = [...results.filter((r) => r.vendorId !== vendorId), { vendorId, skipped: true, permanent: true }]; progress(results); continue; }
      const permanent = error instanceof ApiError && (error.code === 'NOT_FOUND' || [400, 403, 404].includes(error.statusCode));
      result = { vendorId, failed: true, ...(permanent ? { permanent: true } : {}) };
    }
    results = [...results.filter((r) => r.vendorId !== vendorId), result];
    progress(results);
  }
  return results;
}
