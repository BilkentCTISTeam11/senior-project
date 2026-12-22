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

/** F15 + S5: a vendor that takes no inquiry, or whose lines hold a display product (Açık Katalog / ABO), is skipped. */
const SKIP_CODES: readonly string[] = ['INQUIRY_DISABLED', 'VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY'];

/**
 * One thread per vendor. A 409 `INQUIRY_DISABLED` (the vendor switched inquiries off after the page loaded) marks
 * that vendor as skipped and the loop continues, as does S5's `VENDOR_DISPLAY_ONLY` (a display-only catalogue vendor);
 * any other failure still aborts and is shown to the user.
 */
export async function sendDesignInquiries<T extends DesignInquiryVendor>(
  vendors: readonly T[],
  open: (vendor: T) => Promise<{ thread: { id: string } }>,
): Promise<{ threadIds: string[]; skipped: T[] }> {
  const threadIds: string[] = [];
  const skipped: T[] = [];
  for (const vendor of vendors) {
    try {
      threadIds.push((await open(vendor)).thread.id);
    } catch (error) {
      if (isApiError(error) && SKIP_CODES.includes(error.code))
        skipped.push(vendor);
      else throw error;
    }
  }
  return { threadIds, skipped };
}
