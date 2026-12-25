import { isApiError } from '../api/client';
import { isNotFound } from './sendError';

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
 */
const SKIP_CODES: readonly string[] = ['INQUIRY_DISABLED', 'VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY'];

export interface DesignInquiryResult<T> {
  threadIds: string[];
  /** The vendors that have the message now, in the order of `threadIds`. */
  sent: T[];
  skipped: T[];
  /** GENEL-24: the API answered 404. The vendor is closed or suspended, or the design was deleted; the page finds out which. */
  notFound: T[];
  /** After `error`: the vendor whose request failed and those that were not asked any more. */
  failed: T[];
  error?: unknown;
}

/**
 * One thread per vendor. A vendor that takes no message, or is not found, is passed over and the loop goes on. Any other error ends the loop
 * (CV2-05g); the result still says who has the message, so another try can go to the rest only (GENEL-24).
 */
export async function sendDesignInquiries<T extends DesignInquiryVendor>(
  vendors: readonly T[],
  open: (vendor: T) => Promise<{ thread: { id: string } }>,
): Promise<DesignInquiryResult<T>> {
  const result: DesignInquiryResult<T> = { threadIds: [], sent: [], skipped: [], notFound: [], failed: [] };
  for (const [index, vendor] of vendors.entries()) {
    try {
      result.threadIds.push((await open(vendor)).thread.id);
      result.sent.push(vendor);
    } catch (error) {
      if (isApiError(error) && SKIP_CODES.includes(error.code)) result.skipped.push(vendor);
      else if (isNotFound(error)) result.notFound.push(vendor);
      else return { ...result, failed: vendors.slice(index), error };
    }
  }
  return result;
}
