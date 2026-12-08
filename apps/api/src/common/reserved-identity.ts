import { BadRequestException } from '@nestjs/common';
import { PANEL_DEMO_VENDOR_SLUGS } from './demo-vendors';

/**
 * CV3-01b-1 review S2: identities the system creates for itself and nobody may claim through a public or team flow.
 * - Addresses under the RFC 2606 `.invalid` TLD are used by system-owned accounts (the platform line owner, the
 *   importer's vendors); no real mailbox has one, so a sign-up or invite with such an address is always refused.
 * - Store slugs of system-owned vendors (the platform owner and the importer's catalogue vendors) are never derived
 *   for a new registration. The DB also reserves the platform owner's address and slug (20261030130000).
 * - S4-01 (amendment 4): the panel demo store's slug (`renoda-ornek-magaza`), so no registration can take it over.
 */
export const RESERVED_VENDOR_SLUGS: ReadonlySet<string> = new Set([
  'renoda-standart-seri',
  'renoda-acik-katalog',
  'renoda-studyo',
  ...PANEL_DEMO_VENDOR_SLUGS,
]);

export function isReservedEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  return domain === 'invalid' || domain.endsWith('.invalid');
}

export const emailReserved = () =>
  new BadRequestException({ code: 'EMAIL_RESERVED', message: 'This e-mail address cannot be used for an account.' });
