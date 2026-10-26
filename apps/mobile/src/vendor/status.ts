import type { QueryClient } from '@tanstack/react-query';

export const vendorMeKey = ['vendor', 'me'] as const;
const statusCodes = new Set(['VENDOR_NOT_APPROVED', 'VENDOR_READ_ONLY', 'VENDOR_UNAVAILABLE']);

/** Transport-wide: status failures on shared messaging routes also refresh the acting vendor. */
export function refetchVendorStatus(qc: QueryClient, status: number, body: unknown) {
  if (status === 403 && body && typeof body === 'object' && 'code' in body && statusCodes.has(String(body.code))) {
    void qc.invalidateQueries({ queryKey: vendorMeKey });
  }
}
