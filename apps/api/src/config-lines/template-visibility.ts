import { type ProductConfigTemplateRef } from '@keyif/scene-engine';

/**
 * CV3-01b §3.3 allow-list: the platform owner is SUSPENDED, so every public `APPROVED` check hides its products. Exactly
 * four places let them back in, keyed on the `platform_vendors` binding (never on the status): `catalogFor` visibility,
 * the editor batch `available` flag (both through `placeable`), the public share item filter (`PLATFORM_SHARE_PRODUCT`)
 * and the config-line/revision reads.
 */
export interface PlaceableRow {
  status: string;
  deletedAt: Date | null;
  takenDownAt: Date | null;
  vendor: { status: string; platform?: { vendorId: string } | null };
  configTemplate?: { line: { status: string } } | null;
}

/**
 * An active, live product of an approved vendor, or a platform template product of an ACTIVE line. A template product
 * whose line is not ACTIVE is never placeable, whoever owns the line (review S7: a future vendor-owned DRAFT or HIDDEN
 * line must not read as available while the save path refuses it).
 */
export function placeable(p: PlaceableRow): boolean {
  if (p.status !== 'ACTIVE' || p.deletedAt || p.takenDownAt) return false;
  if (p.configTemplate && p.configTemplate.line.status !== 'ACTIVE') return false;
  if (p.vendor.status === 'APPROVED') return true;
  return Boolean(p.vendor.platform) && p.configTemplate?.line.status === 'ACTIVE';
}

/** The vendor's platform binding, for `placeable`. */
export const PLATFORM_BINDING_SELECT = { platform: { select: { vendorId: true } } } as const;

/** A product's template facts, as `/products/batch` `configTemplate` and the engine catalogue read them. */
export const TEMPLATE_REF_SELECT = {
  lineId: true,
  moduleType: true,
  currentRev: true,
  line: { select: { status: true } },
} as const;

export const toTemplateRef = (t: { lineId: string; moduleType: string; currentRev: number; line: { status: string } }): ProductConfigTemplateRef => ({
  lineId: t.lineId,
  lineStatus: t.line.status as ProductConfigTemplateRef['lineStatus'],
  moduleType: t.moduleType as ProductConfigTemplateRef['moduleType'],
  currentRev: t.currentRev,
});

/**
 * The public share's item filter (third place): a platform template product whose line is not DRAFT (a HIDDEN line's
 * modules stay in a stored design, C1). Used as one `OR` arm next to the ordinary `vendor: { status: 'APPROVED' }`.
 */
export const PLATFORM_SHARE_PRODUCT = {
  vendor: { platform: { isNot: null } },
  configTemplate: { line: { status: { not: 'DRAFT' } } },
} as const;
