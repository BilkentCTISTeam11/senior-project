import { unwrap, type Me, type Plan, type TokenPair } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { postAuth } from '../auth/session';

export const registerUser = (body: { name: string; email: string; password: string; privacyConsent: true; marketingConsent: boolean }) =>
  postAuth<TokenPair>('register', body);
export const registerVendor = (body: {
  name: string; email: string; password: string; companyName: string; taxId: string;
  websiteUrl?: string; privacyConsent: true;
  location: { name: string; address: string; city: string; district?: string };
}) => postAuth<TokenPair>('register-vendor', body);
export const forgotPassword = (email: string) => postAuth<void>('forgot-password', { email });
export const resendVerification = () => unwrap<void>(client.POST('/api/v1/auth/resend-verification'));
export const changePassword = (currentPassword: string, newPassword: string) =>
  unwrap<TokenPair>(client.POST('/api/v1/auth/change-password', { body: { currentPassword, newPassword } }));
/** M9-3D: the server revokes every session, purges crops and 3D models and anonymises the account; the caller wipes the phone. */
export const deleteAccount = (password: string) =>
  unwrap<{ status: 'scheduled'; hardDeleteAt: string; purge: 'done' | 'pending' }>(client.POST('/api/v1/users/me/delete', { body: { password } }));
export async function updateMe(body: { name?: string; locale?: 'tr' | 'en' }) {
  const me = await unwrap<Me>(client.PATCH('/api/v1/users/me', { body }));
  queryClient.setQueryData(['me'], me);
  return me;
}
export function usePlans() {
  return useQuery({
    queryKey: ['plans', 'END_USER'],
    // S6: GET /plans answers { plans, creditCosts, ... }; this screen needs the plan rows only (S6-6 adds the price list).
    queryFn: async () => (await unwrap<{ plans: Plan[] }>(client.GET('/api/v1/plans', { params: { query: { audience: 'END_USER' } } }))).plans,
    staleTime: 300_000,
  });
}
export async function switchPlan(planCode: string) {
  await unwrap(client.POST('/api/v1/users/me/plan', { body: { planCode } }));
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}
