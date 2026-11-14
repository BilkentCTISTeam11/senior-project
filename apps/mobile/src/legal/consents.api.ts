import { unwrap } from '@keyif/api-client';
import { client } from '../api/client';
import type { LegalText } from './documents';

/**
 * OC-06 06b: consent routes that follow M9's grant (text version, sha256 and locale in the body). The route is a
 * parameter so that further consents reuse the card and these calls; today there is one.
 */
const routes = {
  'vendor/consents/object-capture': {
    grant: '/api/v1/vendor/consents/object-capture/grant',
    withdraw: '/api/v1/vendor/consents/object-capture/withdraw',
  },
} as const;
export type ConsentRoute = keyof typeof routes;

export type GrantedConsent = { created: boolean; grantedAt: string; textVersion: number };

/** Grants the consent for exactly the text that was shown: its version, the index's sha256 of it and its locale. */
export function grantConsent(route: ConsentRoute, text: Pick<LegalText, 'version' | 'sha256' | 'locale'>): Promise<GrantedConsent> {
  return unwrap<GrantedConsent>(client.POST(routes[route].grant, {
    body: { textVersion: text.version, textSha256: text.sha256, locale: text.locale, client: 'mobile' },
  }));
}

/** Withdraws the consent. Repeating it is fine: the server answers `withdrawn: false` when there was none. */
export function withdrawConsent(route: ConsentRoute): Promise<{ withdrawn: boolean }> {
  return unwrap<{ withdrawn: boolean }>(client.POST(routes[route].withdraw));
}
