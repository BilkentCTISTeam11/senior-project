import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { type Principal } from '../auth/auth.store';
import { type VendorMe } from './vendor.api';

export const enrollmentEndpoint = '/vendor/commerce/submerchant';
type EnrollmentPath = ApiPaths['/api/v1/vendor/commerce/submerchant'];
export type EnrollmentStatus = EnrollmentPath['get']['responses'][200]['content']['application/json'];
export type EnrollmentType = EnrollmentPath['put']['requestBody']['content']['application/json']['type'];

export function useSandboxEnrollment(vendor: VendorMe, principal: Principal | null) {
  const enabled = vendor.commerceAvailable === true && vendor.memberRole === 'OWNER' && vendor.status === 'APPROVED'
    && principal?.role === 'VENDOR_USER' && principal.vendorId === vendor.id;
  return useQuery({
    queryKey: ['vendor', 'sandbox-enrollment', vendor.id, principal?.id], enabled, retry: false,
    queryFn: ({ signal }) => api<EnrollmentStatus>(enrollmentEndpoint, { signal, principalScope: { id: principal!.id, vendorId: vendor.id } }),
  });
}
