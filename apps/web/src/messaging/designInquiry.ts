import { isApiError } from '../api/client';

/** A vendor of a design as the design-inquiry screen sees it (`acceptsInquiries` comes from `GET /designs/:id`). */
export interface DesignInquiryVendor {
  vendorId: string;
  companyName: string;
  acceptsInquiries?: boolean;
}

/** CV2-05g F15: vendors that switched inquiries off are skipped up front; an absent flag means "accepts". */
export function partitionVendors<T extends DesignInquiryVendor>(
  vendors: readonly T[],
): { sendable: T[]; skipped: T[] } {
  const sendable: T[] = [];
  const skipped: T[] = [];
  for (const vendor of vendors)
    (vendor.acceptsInquiries === false ? skipped : sendable).push(vendor);
  return { sendable, skipped };
}

/**
 * F15 + S5: a vendor that takes no inquiry, or whose lines hold a display product (Açık Katalog / ABO), is skipped.
 * GENEL-24: so is one that is gone (closed or suspended). The API answers 404 for a deleted design too; the page tells them apart.
 */
const SKIP_CODES: readonly string[] = ['INQUIRY_DISABLED', 'VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY', 'NOT_FOUND'];

export interface DesignInquiryResult<T> {
  threadIds: string[];
  /** The vendors that have the message now, in the order of `threadIds`. */
  sent: T[];
  skipped: T[];
  /** After `error`: the vendor whose request failed and those that were not asked any more. */
  failed: T[];
  error?: unknown;
}

/**
 * One thread per vendor. A vendor that takes no message is skipped and the loop goes on. Any other error ends the loop
 * (CV2-05g); the result still says who has the message, so another try can go to the rest only (GENEL-24).
 */
export async function sendDesignInquiries<T extends DesignInquiryVendor>(
  vendors: readonly T[],
  open: (vendor: T) => Promise<{ thread: { id: string } }>,
): Promise<DesignInquiryResult<T>> {
  const result: DesignInquiryResult<T> = { threadIds: [], sent: [], skipped: [], failed: [] };
  for (const [index, vendor] of vendors.entries()) {
    try {
      result.threadIds.push((await open(vendor)).thread.id);
      result.sent.push(vendor);
    } catch (error) {
      if (isApiError(error) && SKIP_CODES.includes(error.code)) result.skipped.push(vendor);
      else return { ...result, failed: vendors.slice(index), error };
    }
  }
  return result;
}
