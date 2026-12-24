/**
 * Build-time capabilities of this API image, exposed on `GET /health` as `capabilities`. A key is added by the part that ships the
 * behaviour and never removed while a deployed importer may depend on it (CV2-05v wave 2, finding A1: the importer attaches
 * family siblings only to a RUNNING api that reports every key it needs, so a duplicate-card flood cannot happen).
 *
 * - `family-read@1` (05v-2a): cards, detail, lazy family route and editor batch carry the family contract.
 * - `family-collapse@1` (05v-2b): listings, home, vendor page and counts show one card per family.
 * - `structure-drop@1` (P3-2g-i): rooms accept and keep `drop` on interior WALL structures (hanging walls). NOTE: this list is
 *   no longer catalogue-only; mobile reads it to show the "hangs from the ceiling" switch only when the server carries the schema.
 * - `room-zones@1` (P3-4): room documents carry `zones` (open-plan sub-areas) on create, update and read.
 * - `home-merge@1` (P3-4d): `POST /homes/:id/spaces/:spaceId/merge` turns a room scanned inside another one into a zone of it.
 * - `capture-blocks@1` (P3-5 5b): spaces carry `sessionPose`, capture-layout takes `sessionPose`/`levelElevation`/`elevation` on `placed: false` items,
 *   and `PUT /homes/:id/capture-blocks/:sessionKey/placement` places a pending scan as one block.
 * - `building-massing@1` (P3-8a Rev 3 R3-3/R3-4): `GET /buildings/:id/massing` (all levels, heights, warnings, ETag), `PATCH /buildings/:id/placements` (atomic batch), the building detail's
 *   `units[].warnings` and `units[].roomSummary`, and the schedule on the home area table (`areaBasis` HOME_AREA_TABLE).
 * - `home-exterior@1` (P3-9 S5): `exterior` (the HomeExterior settings, validated by HomeExteriorSchema; null clears) on `PATCH /homes/:id` and on `GET /homes/:id`.
 * - `building-exterior@1` (P3-8e S3 + S5): `exterior` on `PATCH /buildings/:id` and `GET /buildings/:id`, and `GET /buildings/:id/facade` (ETag, 304). Published when the web
 *   slice S5 landed (`BUILDING_EXTERIOR_CAPABILITY_PUBLISHED`), so a client never saw a half-built feature.
 * - `home-contents@1` (P3-3e-3 S2): `GET /homes/:id/contents?levelId=` answers the furniture boxes of one level (ETag, 304, cap 400).
 * - `area-outline@1` (P3-2m): NOT PUBLISHED YET. `POST /homes/:id/spaces/outline` (ARKit corner-tap garden / terrace outline) and the RoomType values ENTRANCE, TERRACE, GARDEN and
 *   RoomSource ARKIT exist in the API, but the phone step that sends them is native and waits for the P3-1c exterior walk. Flip `AREA_OUTLINE_CAPABILITY_PUBLISHED`
 *   when that step ships (and update capabilities.spec.ts).
 * - `home-design@1` (P3-7 S1-S4): NOT PUBLISHED YET. Home design sets (`/homes/:id/designs`, `/home-designs/*`). Rev 4: it is added only when S1-S4 have
 *   all landed, so a client never sees a half-built feature. Flip `HOME_DESIGN_CAPABILITY_PUBLISHED` then (and update capabilities.spec.ts).
 * - `home-design-apply@1` (P3-7 S6): `POST /home-designs/:id/apply` (bulk finish on several rooms, all or nothing, with an inverse). Published with the web confirmation
 *   dialog and undo (`HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED`).
 * - `home-design-furniture@1` (PRO-V1-3): `GET /home-designs/:id/furniture`, the placed products of a set for the furniture layout plan.
 * - `auth-mfa@1` (M2a, docs/architecture/mobile-admin-vendor-access.md): this API understands the second sign-in step (401 MFA_REQUIRED with a ticket,
 *   `POST /auth/mfa/verify`, enrollment under `/auth/mfa/enroll/*`). Whether a code is asked depends on MFA_ADMIN / MFA_VENDOR, not on this key.
 */
export const HOME_DESIGN_CAPABILITY_PUBLISHED = true; // 2026-11-16: S1-S4 landed (API, web, phone), reviewed, Playwright green

/** The capability string of P3-7 S6 (bulk finish). Published now that the web confirmation dialog exists. */
export const HOME_DESIGN_APPLY_CAPABILITY = 'home-design-apply@1';
export const HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED = true; // P3-7 S6: the web confirmation dialog + undo landed

/** PRO-V1-3: `GET /home-designs/:id/furniture` (the furniture layout plan). Published with the web DXF dialog that reads it. */
export const HOME_DESIGN_FURNITURE_CAPABILITY = 'home-design-furniture@1';
export const HOME_DESIGN_FURNITURE_CAPABILITY_PUBLISHED = true;

/** PRO-V2-11: `GET /homes/:id/plan-rooms` and `GET /home-designs/:id/plan-rooms` (the data of the ceiling plan). The web shows the sheet only with it. */
export const HOME_PLAN_ROOMS_CAPABILITY = 'home-plan-rooms@1';
export const HOME_PLAN_ROOMS_CAPABILITY_PUBLISHED = true;

/** The capability string of P3-2m. Defined, never published until the native ARKit step exists. */
export const AREA_OUTLINE_CAPABILITY = 'area-outline@1';
export const AREA_OUTLINE_CAPABILITY_PUBLISHED = false;

export const BUILDING_EXTERIOR_CAPABILITY_PUBLISHED = true; // 2026-11-16: the web slice S5 landed (skin, surroundings, "Dış görünüm" card behind ?exterior=1)

/** M2a: the second sign-in step exists on this API (the phone gates its own step on it, M2c). */
export const AUTH_MFA_CAPABILITY = 'auth-mfa@1';

export const CATALOG_CAPABILITIES: readonly string[] = [
  'family-read@1', 'family-collapse@1', 'structure-drop@1', 'room-zones@1', 'home-merge@1', 'capture-blocks@1', 'home-contents@1', 'building-massing@1', 'home-exterior@1',
  ...(HOME_DESIGN_CAPABILITY_PUBLISHED ? ['home-design@1'] : []),
  ...(HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED ? [HOME_DESIGN_APPLY_CAPABILITY] : []),
  ...(HOME_DESIGN_FURNITURE_CAPABILITY_PUBLISHED ? [HOME_DESIGN_FURNITURE_CAPABILITY] : []),
  ...(HOME_PLAN_ROOMS_CAPABILITY_PUBLISHED ? [HOME_PLAN_ROOMS_CAPABILITY] : []),
  ...(BUILDING_EXTERIOR_CAPABILITY_PUBLISHED ? ['building-exterior@1'] : []),
  ...(AREA_OUTLINE_CAPABILITY_PUBLISHED ? [AREA_OUTLINE_CAPABILITY] : []),
  AUTH_MFA_CAPABILITY,
];
