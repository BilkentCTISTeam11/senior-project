/**
 * Compile-time check (R-090), read by `typecheck` only: nothing imports it. These bodies were documented with another
 * route's schema while two classes shared a name, so the typed client refused the body the API expects.
 */
import type { components, paths } from './schema';

type Body<Name extends keyof components['schemas']> = components['schemas'][Name];
type PostBody<Path extends keyof paths> = paths[Path] extends {
  post: { requestBody: { content: { 'application/json': infer B } } };
}
  ? B
  : never;

export const vendorInvite: PostBody<'/api/v1/vendor/team/invites'> = { name: 'Emre Aydın', email: 'emre@example.com' };
export const adminNote: PostBody<'/api/v1/admin/vendors/{id}/notes'> = { body: 'Called the store.' };
export const designProposal: PostBody<'/api/v1/designs/{id}/ai/propose'> = {
  requestKey: 'click-1',
  baseVersion: 1,
  brief: 'A calm living room',
  mode: 'FULL_ROOM',
};
export const policyRules: Body<'PolicyRuleDto'>[] = [];
