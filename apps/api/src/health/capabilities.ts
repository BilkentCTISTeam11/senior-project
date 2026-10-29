/**
 * Build-time capabilities of this API image, exposed on `GET /health` as `capabilities`. A key is added by the part that ships the
 * behaviour and never removed while a deployed importer may depend on it (CV2-05v wave 2, finding A1: the importer attaches
 * family siblings only to a RUNNING api that reports every key it needs, so a duplicate-card flood cannot happen).
 *
 * - `family-read@1` (05v-2a): cards, detail, lazy family route and editor batch carry the family contract.
 * - `family-collapse@1` (05v-2b): listings, home, vendor page and counts show one card per family.
 */
export const CATALOG_CAPABILITIES: readonly string[] = ['family-read@1', 'family-collapse@1'];
