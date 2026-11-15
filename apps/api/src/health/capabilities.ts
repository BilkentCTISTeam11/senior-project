/**
 * Build-time capabilities of this API image, exposed on `GET /health` as `capabilities`. A key is added by the part that ships the
 * behaviour and never removed while a deployed importer may depend on it (CV2-05v wave 2, finding A1: the importer attaches
 * family siblings only to a RUNNING api that reports every key it needs, so a duplicate-card flood cannot happen).
 *
 * - `family-read@1` (05v-2a): cards, detail, lazy family route and editor batch carry the family contract.
 * - `family-collapse@1` (05v-2b): listings, home, vendor page and counts show one card per family.
 * - `capture-quality@1` (M9-7b S2): capture-room bodies (single and home) accept `captureQuality` on a DETECTOR object (`@Allow`, parsed silently, kept only when well formed); the phone sends it only when listed.
 * - `structure-drop@1` (P3-2g-i): rooms accept and keep `drop` on interior WALL structures (hanging walls). NOTE: this list is
 *   no longer catalogue-only; mobile reads it to show the "hangs from the ceiling" switch only when the server carries the schema.
 */
export const CATALOG_CAPABILITIES: readonly string[] = ['family-read@1', 'family-collapse@1', 'structure-drop@1', 'capture-quality@1'];
