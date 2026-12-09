import { isHiddenDemoVendorSlug } from '../common/demo-vendors';
import { type VendorStatus } from '../generated/prisma/client';

export function vendorCanReadCommerce(status: VendorStatus, slug: string) {
  return (status === 'APPROVED' || status === 'SUSPENDED') && !isHiddenDemoVendorSlug(slug);
}
