import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { isAiModelPriced, isAiModelUsable } from '../ai/ai-pricing';
import { JUDGE_BAND_LIMITS_FORMAT, judgeBandLimitsOf } from '../capture-ai/judge-band';
import { evidenceStorageError } from './evidence-storage';
import { layoutCaptureDirError } from './layout-capture-dir';
import { DETAILED_PROMPT_VERSION_DEFAULT, DETAILED_PROMPT_VERSION_SETTINGS, DETAILED_PROMPT_VERSIONS_NEEDING_F3, DETAILED_PROMPT_VERSIONS_NEEDING_F4, DETAILED_PROMPT_VERSIONS_PRUNING, FINISH_VERSION_SETTINGS } from './photo-model-versions';
import { privateStorageProblems } from './private-storage.config';
import { parseAdminAreas } from '../admin/admin-areas';

/** Empty or blank counts as unset (compose passes `${X:-}` as an empty string). */
const optionalString = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const elapsedHours = z.union([z.int(), z.string().regex(/^\d{1,10}$/).transform(Number)])
  .pipe(z.int().min(0).max(2_147_483_647)).default(0);

const buyerRiskLimitMinor = z.string().regex(/^(?:0|[1-9][0-9]{0,18})$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807', 'amount exceeds signed 64-bit range').default('0');

/**
 * An http(s) origin for mail links, e.g. `https://partner.renoda.app`: no path, query or fragment, so `${base}/vendor` is
 * always a well-formed link (a trailing slash is dropped).
 */
const publicBaseUrl = z
  .string()
  .url()
  .refine((v) => {
    if (!URL.canParse(v)) return false; // the url() issue above already names it; refinements still run after it
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password;
  }, 'must be an http(s) origin without a path, e.g. https://partner.renoda.app')
  .transform((v) => v.replace(/\/+$/, ''))
  .optional();

/** Largest accepted value of a monthly AI budget setting, in USD: far above any real budget, far below an unlimited one. */
export const AI_BUDGET_MAX_USD = 100_000;
/** A monthly USD ceiling. An empty value coerces to 0 (fail closed: blocked, or capture off). */
const budgetUsd = (fallback: number) => z.coerce.number().finite().nonnegative().max(AI_BUDGET_MAX_USD).default(fallback);
const captureModel = (fallback: string) => z.string().trim().optional().transform((v) => v || fallback);
const CAPTURE_MODEL_SETTINGS = ['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL', 'AI_CAPTURE_REFINE_MODEL'] as const;


const VENDOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** OC-12: the test submit allow-list, or null when it is not a list of UUIDs (lower-cased, de-duplicated). */
export function submitTestUserIdsOf(value: string): string[] | null {
  const ids = value.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean);
  return ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) ? [...new Set(ids)] : null;
}

/** OC-36: the one word that opens a vendor list to every vendor; alone, never beside ids. */
export const PHOTO_MODEL_ALL_VENDORS = 'all';
/** OC-10a part 7: `PHOTO_MODEL_VENDOR_IDS` as a list (lower case, no repeats), or `['all']`; null when an entry is not a UUID. Empty = nobody. */
export function photoModelVendorIdsOf(value: string | undefined): string[] | null {
  const ids = (value ?? '').split(',').map((id) => id.trim().toLowerCase()).filter((id) => id.length > 0);
  if (ids.length === 1 && ids[0] === PHOTO_MODEL_ALL_VENDORS) return [PHOTO_MODEL_ALL_VENDORS];
  return ids.every((id) => VENDOR_ID.test(id)) ? [...new Set(ids)] : null;
}
/** Whether a list `photoModelVendorIdsOf` read opens the route for this vendor. */
export const photoModelListAllows = (list: readonly string[], vendorId: string): boolean => list.includes(PHOTO_MODEL_ALL_VENDORS) || list.includes(vendorId.toLowerCase());

/**
 * Phase 3 owner decision 5 (2026-12-02): a STRICT mode flag. Trimmed and lower-cased; unset or empty = `fallback`; any other value fails
 * startup validation with a message naming the flag, the allowed values and the value given (e.g. "AI_RELATION_GRAPH must be one of
 * off|shadow (got 'active')"). Never silently treated as off at boot. Used by AI_RELATION_GRAPH; AI_GLOBAL_LAYOUT_SCORE follows the same rule.
 */
export const strictModeFlag = <const T extends readonly [string, ...string[]]>(name: string, values: T, fallback: T[number]) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v),
    z.enum(values, { error: (iss) => `${name} must be one of ${values.join('|')} (got '${String(iss.input)}')` }).default(fallback as never),
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  API_PORT: z.coerce.number().int().positive().default(3000),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  WEB_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  /**
   * Subdomains P2 (docs/architecture/subdomains-partner-admin.md 3.6): the base of the links in mails to vendors
   * (https://partner.renoda.app) and to admins (https://admin.renoda.app). Unset or empty = WEB_PUBLIC_URL, i.e. every mail
   * is exactly what it was before. Set both only at stage 2, together with LEGACY_PANEL_REDIRECTS=on.
   */
  PARTNER_PUBLIC_URL: optionalString.pipe(publicBaseUrl),
  ADMIN_PUBLIC_URL: optionalString.pipe(publicBaseUrl),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /**
   * Subdomains P3b (docs/architecture/subdomains-partner-admin.md 3.3): the allowed origins of the asset bucket's CORS rule (the
   * panels and the editor load GLB files by XHR), comma-separated. Unset or empty = CORS_ORIGINS, i.e. the rule written today.
   * With the partner and admin hosts it must list all four web origins. Where the asset token is object-scoped the API cannot
   * write the rule and it is kept by hand in the R2 dashboard (docs/ops/deploy-ai-server.md).
   */
  ASSET_CORS_ORIGINS: optionalString,
  /** Set to false only on a developer machine to run browser E2E suites; ignored in production. */
  RATE_LIMIT_ENABLED: bool.default(true),
  /**
   * S6 §4.6: paid checkout switch. Only the exact strings 'true' / 'false' (a typo must not hide); default off. No checkout
   * exists yet, so production refuses 'true' (billing/rules.ts `assertPaymentsDisabled` refuses it on every money path too).
   */
  PAYMENTS_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Before live activation, complete company incorporation, the iyzico marketplace contract and review withdrawal, held funds and return shipping with legal counsel. */
  COMMERCE_ENABLED: z.enum(['on', 'off']).default('off'),
  COMMERCE_AUTO_CONFIRM_HOURS: elapsedHours,
  COMMERCE_SHIPMENT_TIMEOUT_HOURS: elapsedHours,
  COMMERCE_NEW_BUYER_AGE_HOURS: elapsedHours,
  COMMERCE_NEW_BUYER_LIMIT_MINOR: buyerRiskLimitMinor,
  IYZICO_SANDBOX_ENABLED: z.enum(['on', 'off']).default('off'),
  IYZICO_SANDBOX_CHECKOUT_READY: z.enum(['on', 'off']).default('off'),
  IYZICO_SANDBOX_PAYOUT_ENABLED: z.enum(['on', 'off']).default('off'),
  IYZICO_SANDBOX_CLAIM_REFUNDS_ENABLED: z.enum(['on', 'off']).default('off'),
  IYZICO_SANDBOX_ACCOUNT_ID: optionalString,
  IYZICO_SANDBOX_API_KEY: optionalString,
  IYZICO_SANDBOX_SECRET_KEY: optionalString,
  IYZICO_SANDBOX_CALLBACK_ORIGIN: optionalString,
  IYZICO_SANDBOX_PAYLOAD_KEY: optionalString,
  /** SEO-01: false until launch → robots.txt disallows everything and the sitemap is empty. */
  SEO_INDEXING: bool.default(false),
  /**
   * SEO-02: with SEO_INDEXING on, robots.txt still disallows the model-training crawlers (GPTBot, ClaudeBot, Google-Extended, …)
   * unless this is true. AI search/retrieval agents (OAI-SearchBot, Claude-SearchBot, PerplexityBot, …) are allowed either way.
   */
  SEO_AI_TRAINING: bool.default(false),
  /** SEO-02: the SPA shell the server-rendered /p/:slug and /v/:slug pages are built from (the `web` Caddy container). */
  SEO_SPA_INDEX_URL: z.string().url().default('http://web/index.html'),
  /** CV2-09 activation gate: while false every product/design read resolves recess depth 0 (inert); turn on per environment only after the editor and renderer shipped. */
  RECESS_ENABLED: bool.default(false),
  /** CV3 custom furniture: while false, new or changed CV3 scene content is refused (422 FEATURE_DISABLED); unchanged stored content stays saveable. */
  CUSTOM_FURNITURE_ENABLED: bool.default(false),
  /**
   * CV3-09 storage systems (wardrobe, bookcase, TV unit, vestiyer; scene capability `custom-furniture-v3`): while false, new or changed storage
   * content (a storage template item or a `config.interior`) is refused (422 FEATURE_DISABLED); unchanged stored content stays saveable. Needs
   * CUSTOM_FURNITURE_ENABLED (checked at boot).
   */
  CUSTOM_STORAGE_ENABLED: bool.default(false),
  /**
   * M9-3b rollout switch. While false (the default outside production; unset means true when NODE_ENV=production) the detector consent gates (model download, crop PUT, GEN photos, detector boxes
   * in a room POST) compute their decision, log a counter (no ids) and ALLOW; grant/withdraw, evidence and the purge on withdrawal
   * work regardless. Turn it on per environment once the phone ships the consent screens (3c).
   */
  DETECTOR_CONSENT_ENFORCED: bool.optional(),
  /**
   * MOD-1a modular sofas: while false, new or structurally changed compositions are refused (422 FEATURE_DISABLED); unchanged
   * stored ones stay saveable. A moved group is unchanged for the flag rule, but it still needs a loaded system revision to
   * lay out; with no system it is refused (422 COMPOSITION_SYSTEM_UNKNOWN).
   */
  MODULAR_ENABLED: bool.default(false),
  /**
   * CV2-16e0a stretchable products and host binding (`item-params-v1`, `item-host-v1`): while false, a new or changed
   * `params`/`host` on a placed item is refused (422 FEATURE_DISABLED); unchanged stored values stay saveable.
   */
  ITEM_PARAMS_ENABLED: bool.default(false),
  /**
   * CV2-21 layered curtain rails (`curtain-layers-v1`): while false, a new or changed `layers` on a curtain rail is refused
   * (422 FEATURE_DISABLED); unchanged stored layers stay saveable and removal-only edits (clearing a slot, shrinking or dropping
   * `layers`, removing the rail) are always allowed. Stored layers still render and validate (the geometry is data driven).
   */
  CURTAIN_LAYERS_ENABLED: bool.default(false),
  /**
   * CV2-25 skirting presets (`skirting-v1`): while false, new or changed skirting-v1 content on the baseboard (`profile`,
   * `productId`, `variantId`, `matchFloor`, `wallOverrides`) is refused (422 FEATURE_DISABLED); unchanged stored content stays
   * saveable and removal-only edits are always allowed. A client that did not declare `skirting-v1` is refused 409
   * SCENE_CAPABILITY_REQUIRED on a design that holds such content, whatever the flag.
   */
  SKIRTING_ENABLED: bool.default(false),
  /**
   * 66-E draped bedding (`bedding-fold-v1`, `bedding-drape-v1`): while false the catalogue's drape and fold metadata is ignored (every bedding
   * product stays flat) and a new or changed `fold` on a placed item is refused (422 FEATURE_DISABLED); unchanged stored `fold` stays saveable.
   * A client that did not declare the keys is refused 409 SCENE_CAPABILITY_REQUIRED on a design that holds a folded or draped guest.
   */
  BEDDING_DRAPE_ENABLED: bool.default(false),
  /**
   * LV-8 ADR-1 free colour (`material-color-v1`): while false, a new or changed `colorHex` on a floor, wall, ceiling,
   * structure finish or baseboard is refused (422 FEATURE_DISABLED); unchanged stored colours stay saveable and removal-only
   * edits are always allowed. A client that did not declare `material-color-v1` is refused 409 SCENE_CAPABILITY_REQUIRED on a
   * design that holds a colour, whatever the flag.
   */
  MATERIAL_COLOR_ENABLED: bool.default(false),
  /**
   * LV-8 ADR-1 design layer (`design-zones-v1`, `design-walls-v1`, `design-openings-v1`): one flag per content family of
   * `SceneDocument.designZones` (floor zones, ceiling zones and ceiling presets; wall zones, new walls and joinery; ceiling openings and designed
   * openings). While false, a new or changed zone of the family is refused (422 FEATURE_DISABLED); unchanged stored zones stay saveable
   * and removal-only edits are always allowed. A client that did not declare the key is refused 409 SCENE_CAPABILITY_REQUIRED on a
   * design that holds such a zone, whatever the flag. ROLLBACK means flag off, never reverting the API (an older zod strips the layer).
   */
  DESIGN_ZONES_ENABLED: bool.default(false),
  DESIGN_WALLS_ENABLED: bool.default(false),
  DESIGN_OPENINGS_ENABLED: bool.default(false),
  /**
   * LV-8f-4 (`design-wall-openings-v1`): designed frame-only wall openings (`WALL_OPENING` zones: a window or balcony door that exists in one design
   * only). Same rule as the flags above: a new or changed zone is refused while false (422 FEATURE_DISABLED), stored ones stay saveable. Turn it
   * on only in the test environment until the web declares the key.
   */
  DESIGN_WALL_OPENINGS_ENABLED: bool.default(false),
  /**
   * LV-8k wall thickness: while false, a new or changed `thickness` of a room wall (`PATCH /rooms/:id` `wallThickness`) is refused
   * (422 FEATURE_DISABLED); clearing a value (`null`) and round-trips (the stored value sent again) are always allowed. Stored thicknesses
   * are kept on every PATCH whatever the flag. Roll back by flag, never by reverting the API (an older zod strips the field).
   */
  WALL_THICKNESS_ENABLED: bool.default(false),
  /**
   * CV3-10 built-in walls and lighting (`wall-treatments-v1`: a wall zone's `panel` / `recesses`, `lighting.builtInLedOn`). While false a new
   * or changed treatment (or a new switch value) is refused (422 FEATURE_DISABLED); stored ones stay saveable and removal is always allowed.
   * The zones are WALL_ZONEs, so writing them also needs DESIGN_WALLS_ENABLED. Off until the owner round (spec §11).
   */
  WALL_TREATMENTS_ENABLED: bool.default(false),
  /**
   * S1-01 saved cameras (`saved-cameras-v1`: `scene.cameras`). While false a new camera id or a changed camera entry is refused
   * (422 FEATURE_DISABLED); stored cameras stay saveable, and deleting or reordering them is always allowed. A share copy drops
   * the cameras (they are the author's views), so it is never refused for them. Off until the owner turns it on.
   */
  SAVED_CAMERAS_ENABLED: bool.default(false),
  /**
   * PRO-V1-25 sample requests of a client project (docs/tasks/pro/PRO-V1-25-sample-requests.md). While false no new request is sent
   * and no product shows that it offers samples (422 FEATURE_DISABLED); stored requests stay readable and closable, and the hourly
   * deletion of delivery addresses keeps running. Keep false until the new privacy text and seller agreement are in force and the
   * vendor notice period of seller agreement 15.1 is over (PRO-V1-25 section 9).
   */
  SAMPLE_REQUESTS_ENABLED: bool.default(false),
  /**
   * S7-02 light profiles (`light-profiles-v1`: `FixtureLight.profileId`). Enabled by default; if turned off, new or changed
   * `profileId` values are refused (422 FEATURE_DISABLED) while existing ones remain saveable and removal is always allowed.
   */
  LIGHT_PROFILES_ENABLED: bool.default(true),
  /**
   * CV3-11 built-in lighting extras (`light-lines-v1`: LIGHT_LINE and STAIR_LIGHT design zones, a recess's `ledSides` / `ledShelves` / `backGlow`).
   * While false a new or changed one is refused (422 FEATURE_DISABLED); stored ones stay saveable and removal is always allowed. A recess
   * extra is also a WALL_ZONE write, so it needs DESIGN_WALLS_ENABLED and WALL_TREATMENTS_ENABLED too; the lines need this flag alone on the server. Off until the owner round.
   */
  LIGHT_LINES_ENABLED: bool.default(false),
  /**
   * PRO-V1-8 off-platform products of a client project (docs/tasks/pro/PRO-V1-8-external-products.md). While false, adding, editing and
   * photo uploads are refused (422 FEATURE_DISABLED) and the web hides the card and the admin tab; stored products stay readable and
   * deletable. Off until both parts of the task (the project list, then the products inside designs) are live.
   */
  EXTERNAL_PRODUCTS_ENABLED: bool.default(false),
  /**
   * PRO-V1-7b renders kept in a client project (docs/tasks/pro/PRO-V1-7b-batch-render.md). While false an upload is refused (422
   * FEATURE_DISABLED); stored renders stay readable, deletable and usable in a presentation. Off until both parts of the task (the
   * project page, then the batch in the editor) are live.
   */
  PROJECT_RENDERS_ENABLED: bool.default(false),
  /**
   * PRO-V1-24 moodboard of a client project (docs/tasks/pro/PRO-V1-24-moodboard.md). While false no tile is added, edited or moved (422
   * FEATURE_DISABLED); stored tiles stay readable and deletable. Off until all four parts of the task (API, page, editor, presentation)
   * are live and the legal texts about uploaded pictures were checked (section 13, Q9). Off after use: the web app has no link to a board.
   */
  MOODBOARD_ENABLED: bool.default(false),
  /**
   * PRO-V2-12 electrical points of a design (`electrical-points-v1`: `scene.electrical`; docs/tasks/pro/PRO-V2-12-electrical-plan.md). While
   * false a new or changed point or link is refused (422 FEATURE_DISABLED); any part of what is stored stays saveable. Off until the editor,
   * the check and the sheet (PRs 2 to 4 of the task) are live.
   */
  ELECTRICAL_PLAN_ENABLED: bool.default(false),
  /**
   * S9 audit: S7-03 bake uploads kill switch. While false (the default), the POST /designs/:id/bakes endpoint returns
   * 422 FEATURE_DISABLED; GET (listing) and DELETE remain available. Turn on only after KVKK R2 purge is implemented
   * (should-fix S2). Once on, users may upload bakes to R2.
   */
  BAKE_UPLOADS_ENABLED: bool.default(false),

  /**
   * M9-4 scan-to-editor matcher (docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md §6). While false (the default) nothing is
   * queued and `GET /rooms/:id/match` answers 404 MATCH_DISABLED. When true only accounts with the ROOM_DETECTOR feature get runs.
   * The `matcher` container has its own switch of the same name in infra/.env.matcher.
   */
  ROOM_MATCH_ENABLED: bool.default(false),
  /**
   * M9-4 P1d calibration page (docs/tasks/mobile/M9-4-P1d-calibration-spec.md 2). All three must be set for the owner-only routes to answer; any
   * other state (flag off, an empty or malformed list) is 404 CALIBRATION_DISABLED. ADMIN_IDS: the owner's admin account(s); USER_IDS: the owner's
   * own test END_USER accounts whose rooms and crops may be shown. Comma-separated uuids.
   */
  ROOM_MATCH_CALIBRATION_ENABLED: bool.default(false),
  ROOM_MATCH_CALIBRATION_ADMIN_IDS: optionalString,
  ROOM_MATCH_CALIBRATION_USER_IDS: optionalString,

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  /**
   * M9-3D: key of the HMAC that pseudonymises the user id in `consent_evidence` (survives account deletion). Required in
   * production (>= 32 chars) and never derived from another secret; development and test use a fixed dev key. Keep it for as
   * long as evidence is kept: losing it makes old rows unlinkable to a person. Rotation: move the old value to
   * CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS and set a new one; rows carry the id of the key that made them.
   */
  CONSENT_EVIDENCE_HMAC_KEY: optionalString.pipe(z.string().min(32).optional()),
  CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS: optionalString.pipe(z.string().min(32).optional()),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),
  /**
   * M1 (docs/architecture/mobile-admin-vendor-access.md): only read on the phone surface (`X-Renoda-Surface: app`, which Caddy
   * sends only once MOBILE_SURFACE=app). APP_ADMIN_AREAS: comma-separated console areas an admin may use there; unset = the
   * founder's MD1 set (everything except `admins` and `settings`). An unknown name stops the boot. APP_ADMIN_SESSION_TTL: the
   * longest an admin session started or refreshed on the phone lives after its sign-in (e.g. `12h`); unset = no cap (today).
   */
  APP_ADMIN_AREAS: optionalString,
  APP_ADMIN_SESSION_TTL: optionalString.pipe(z.string().regex(/^\d+[smhd]$/, 'must look like 12h').optional()),
  /**
   * M2 (docs/architecture/mobile-admin-vendor-access.md O2): the sign-in code (TOTP) after the password.
   * MFA_ADMIN: `off` (today), `optional` (asked only of admins who set one up), `required` (every admin, every surface; an admin
   * without one can set it up only on the admin surface, X-Renoda-Surface: admin, i.e. ADMIN_HOST behind Access; elsewhere the
   * sign-in is refused). MFA_VENDOR: `off` or `optional` (vendors who set one up are asked for it).
   * MFA_ENCRYPTION_KEY encrypts the stored secrets (>= 32 characters, never derived from another secret); required as soon as
   * either flag is not `off`, in every environment. Rotation: move the old value to MFA_ENCRYPTION_KEY_PREVIOUS and set a new one;
   * rows name the key that sealed them. Losing both keys means every factor has to be set up again.
   */
  MFA_ADMIN: z.enum(['off', 'optional', 'required']).default('off'),
  MFA_VENDOR: z.enum(['off', 'optional']).default('off'),
  MFA_ENCRYPTION_KEY: optionalString.pipe(z.string().min(32).optional()),
  MFA_ENCRYPTION_KEY_PREVIOUS: optionalString.pipe(z.string().min(32).optional()),
  /**
   * M3 (docs/architecture/mobile-admin-vendor-access.md O6), all `off` by default (today's behaviour).
   * AUTH_EVENTS: `on` records sign-ins (success, failure, wrong code, token reuse, closed session) in `auth_events` with the
   * surface, a coarse device label, a coarse address (IPv4 /24, IPv6 /48) and the Cloudflare country, and opens the session list
   * with remote sign-out (`/auth/sessions`, and for admins `/admin/accounts/:id/sessions`). Records are deleted after 90 days (MD6).
   * AUTH_NEW_DEVICE_MAIL: `on` mails the account owner after a sign-in from a device not seen in the last 90 days; needs
   * AUTH_EVENTS=on. LOGIN_BACKOFF: `on` adds a growing wait per account and address after repeated wrong passwords (never a hard
   * lock), on top of the per-address limit of the login route.
   */
  AUTH_EVENTS: z.enum(['off', 'on']).default('off'),
  AUTH_NEW_DEVICE_MAIL: z.enum(['off', 'on']).default('off'),
  LOGIN_BACKOFF: z.enum(['off', 'on']).default('off'),
  /**
   * GENEL-12: how many sessions an account may have open, the phone app and the web counted separately. A sign-in over the limit
   * closes the session with the oldest sign-in. 0 = no limit. Works whatever AUTH_EVENTS says (the record needs it).
   */
  AUTH_MAX_SESSIONS: z.preprocess((v) => (typeof v === 'string' ? v.trim() || undefined : v), z.coerce.number().int().min(0).max(100).default(10)),
  /**
   * M4 (docs/architecture/mobile-admin-vendor-access.md O5): a fresh check before risky actions (routes marked `@StepUp()`).
   * `off` (default, today's behaviour): nothing is asked and `/auth/step-up` answers 404. `log`: nothing is asked; a risky request
   * without a fresh check is let through and recorded (an auth_events row while AUTH_EVENTS=on, else a log line). `enforce`: such a
   * request answers 403 STEP_UP_REQUIRED until the session passes `/auth/step-up` (the sign-in code, or the password for an
   * account without one); the check holds for five minutes.
   */
  STEP_UP: z.enum(['off', 'log', 'enforce']).default('off'),
  /**
   * M5 (docs/architecture/mobile-admin-vendor-access.md O3): sessions bound to a key in the phone's secure hardware.
   * `off` (default, today's behaviour): `/auth/device` answers 404 and refresh is unchanged (no extra query). `log`: the phone binds
   * its key at sign-in and signs every refresh; a missing or wrong signature, or an unbound session on the phone (`app`) surface,
   * is recorded (DEVICE_CHECK_FAILED in auth_events while AUTH_EVENTS=on, else a log line) and the refresh goes ahead, so old
   * sessions keep working. `enforce`: such a refresh answers 401 (DEVICE_SIGNATURE_REQUIRED, DEVICE_SIGNATURE_INVALID or
   * DEVICE_BINDING_REQUIRED); the web's cookie sessions are never bound and keep working.
   */
  DEVICE_BINDING: z.enum(['off', 'log', 'enforce']).default('off'),
  /**
   * Subdomains P3a (docs/architecture/subdomains-partner-admin.md 3.2): which roles may hold a session on which surface
   * (`X-Renoda-Surface`, set by Caddy). `off` (default, today's behaviour): the rule is not evaluated. `log`: a violation is
   * logged (route, role, surface) and let through. `enforce`: refused; a missing or unknown header then allows no session at all
   * (public routes only), so a request that bypasses Caddy fails closed. Rule: END_USER on consumer/app, VENDOR_USER on
   * partner/app, ADMIN on admin and (APP_SURFACE_ADMIN) app, every role on `all`; register, register-vendor, the vendor and admin
   * invites, reset-password and verify-email are bound the same way.
   * APP_SURFACE_ADMIN: `true` (default, empty = true; kept true by D1) lets admins hold a session on the phone (`app`); `false` is
   * the API's kill switch next to Caddy's APP_ADMIN. Like the rest of the rule it refuses only under SURFACE_ENFORCEMENT=enforce (under
   * `log` it is only logged); until then Caddy's APP_ADMIN is the switch that takes admin off the phone.
   * P3b (3.3, 3.4) runs under the same switch: in `enforce` the API's CORS list is per surface (none on consumer, partner and
   * admin, which are same-origin; CORS_ORIGINS on app and all; none without the header), and a refresh or logout that uses the
   * cookie (no body token) must come from the surface's own origin (403 ORIGIN_REFUSED). `log` only logs both.
   */
  SURFACE_ENFORCEMENT: z.enum(['off', 'log', 'enforce']).default('off'),
  APP_SURFACE_ADMIN: optionalString.pipe(z.enum(['true', 'false']).optional()),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),
  ASSET_PUBLIC_URL: z.string().url(),
  /**
   * The private review bucket (renders and photo-model files). Its readers take it from `process.env` on each call
   * (storage/review-keys.ts), and Nest copies only the VALIDATED keys of a `.env` file into `process.env`: without this
   * line a value that lives in a `.env` file never arrived there, and the judge and the photo model stayed idle with
   * NO_REVIEW_STORAGE (found on the local test stack, 2026-11-15). A value from the process environment (compose) was
   * never affected. Empty = no review storage.
   */
  S3_REVIEW_BUCKET: z.string().trim().optional().default(''),
  /**
   * OC-05 capture evidence: a private bucket of its own with a key pair of its own (endpoint and region are the S3_ ones). All
   * three together or none; empty = evidence off (the upload answers 503). Checked in `validateEnv` (evidenceStorageError).
   */
  S3_EVIDENCE_BUCKET: z.string().trim().optional().default(''),
  S3_EVIDENCE_ACCESS_KEY_ID: z.string().trim().optional().default(''),
  S3_EVIDENCE_SECRET_ACCESS_KEY: z.string().trim().optional().default(''),
  /**
   * OC-05: optional, comma-separated public URL bases at which the evidence bucket could be served (its r2.dev URL, a custom
   * domain). The start-up check also tries an anonymous read there; an empty value adds nothing.
   */
  S3_EVIDENCE_PROBE_URLS: z.string().trim().optional().default(''),
  /**
   * M9-1a §4, all optional: a private bucket (no public URL, no CORS, presigned reads only) and its own token. Unset bucket →
   * the private store is off (detector downloads answer DETECTOR_NONE). Rules: config/private-storage.config.ts.
   */
  S3_PRIVATE_BUCKET: optionalString,
  S3_PRIVATE_ACCESS_KEY_ID: optionalString,
  S3_PRIVATE_SECRET_ACCESS_KEY: optionalString,

  MAIL_PROVIDER: z.enum(['smtp', 'resend', 'noop']).default('smtp'),
  MAIL_FROM: z.string().default('Renoda <no-reply@keyif.local>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  RESEND_API_KEY: z.string().optional().default(''),
  /**
   * MAIL_BOUNCE_TRACKING: `on` opens POST /api/v1/webhooks/resend (signed with RESEND_WEBHOOK_SECRET; refused while the secret
   * is unset), records hard bounces, complaints and provider suppressions, skips later mail to those addresses and shows the
   * mark on the admin team screen. `off` (default): the endpoint answers 404, nothing is recorded or skipped.
   */
  MAIL_BOUNCE_TRACKING: z.enum(['off', 'on']).default('off'),
  /** The Resend webhook signing secret (`whsec_…`, Svix format). Secret: only in the server's env, never in the repo. */
  RESEND_WEBHOOK_SECRET: z.string().optional().default(''),

  MAPTILER_API_KEY: z.string().optional().default(''),
  AI_CHAT_ENABLED: bool.default(false),
  AI_CHAT_ANON_ENABLED: bool.default(false),
  AI_CHAT_MODEL_FAST: z.string().trim().min(1).default('claude-haiku-5-5'),
  AI_CHAT_MODEL_BALANCED: z.string().trim().min(1).default('claude-sonnet-5-5'),
  AI_CHAT_MODEL_STRONG: z.string().trim().min(1).default('claude-opus-5-5'),
  AI_MODEL: z.string().min(1).default('claude-haiku-5-5'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  /** Empty = the SDK's own default host. Deliberately NOT the SDK's ANTHROPIC_BASE_URL, so a stray env var cannot redirect the key. */
  AI_BASE_URL: z.union([z.literal(''), z.string().url()]).optional().default(''),
  /**
   * Ceiling for every AI call per UTC month, capture included, summed from ai_calls.cost_micro_usd (AI-04 gate, S-3; OC-04 D2: one
   * hard total). 0 blocks all calls. At most AI_BUDGET_MAX_USD so a typo cannot make the ceiling effectively unlimited.
   */
  AI_MONTHLY_BUDGET_USD: budgetUsd(20),
  /** SQ-02a enrichment model: trimmed, empty = default; unpriced models are refused at start-up. */
  AI_ENRICH_MODEL: captureModel('claude-haiku-5-5').refine(isAiModelPriced, 'must name a priced AI model'),
  /**
   * OC-04 capture models: trimmed, empty = the default. Not refused at start (a bad value must not stop the API): an unpriced
   * model is logged once at start by name and fails each capture call on it with AI_MODEL_UNPRICED.
   */
  AI_CAPTURE_PRECHECK_MODEL: captureModel('claude-haiku-5-5'),
  /** Model of `capture-build` and `capture-review`. */
  AI_CAPTURE_BUILD_MODEL: captureModel('claude-opus-5-6'),
  AI_CAPTURE_JUDGE_MODEL: captureModel('claude-opus-5-6'),
  /** OC-11 slice 2a: model of `capture-refine` (the refinement layer's INSPECT call). */
  AI_CAPTURE_REFINE_MODEL: captureModel('claude-opus-5-6'),
  /**
   * OC-04: ceiling per UTC month for all capture features together, inside AI_MONTHLY_BUDGET_USD (the start is refused when it is
   * above it). 0 (the default) turns capture off: nothing is sent.
   */
  AI_CAPTURE_MONTHLY_BUDGET_USD: budgetUsd(0),
  /**
   * OC-04: ceiling per UTC month for one vendor's capture features. 0 also turns capture off. OC-10a (owner, 2026-11-14): 20,
   * was 5: three products at their photo-model cap of 6 USD, or about ten typical ones, plus judgements. OC-11 slice 2a (owner,
   * plan rule 33 a): 50, so that the refinement layer (about 0.5 USD a scan, at most 10 refined scans a vendor a day) fits.
   */
  AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD: budgetUsd(50),
  /**
   * OC-10a part 5: ceiling per UTC month for `capture-build` and `capture-review` together, inside
   * AI_CAPTURE_MONTHLY_BUDGET_USD (the start is refused when it is above it), so that builds cannot use up what the judge and
   * the pre-check run on. 0 (the default) turns the build features off; the judge and the pre-check do not read it.
   */
  AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: budgetUsd(0),
  /**
   * AI-30 owner decision (2026-11-16): ceiling per UTC month for the chat features together (`AI_CHAT_FEATURES`), inside
   * AI_MONTHLY_BUDGET_USD (the start is refused when it is above it). Unset or empty = no separate chat ceiling (the whole-app
   * ceiling alone). 0 pauses chat. Only the chat calls' own rows count; a design proposal a chat turn starts is the `propose`
   * feature and counts against the whole-app ceiling only.
   */
  AI_CHAT_MONTHLY_BUDGET_USD: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().finite().nonnegative().max(AI_BUDGET_MAX_USD).optional()),
  AI_LEASE_TTL_SECONDS: z.coerce.number().int().min(10).max(900).default(120),
  /**
   * OC-08 08b-1: the capture judge's runner (`CaptureJudgeRunner`). While false (the default), or while either capture ceiling is
   * 0, nothing is enrolled or claimed and waiting judgements stay PENDING. Needs S3_REVIEW_BUCKET (no renders, no judgement).
   */
  CAPTURE_JUDGE_ENABLED: bool.default(false),
  /**
   * OC-08c: the pre-check (`POST vendor/products/:productId/capture-precheck`). While false (the default), or while either
   * capture ceiling is 0, the route answers 503 before reading its body and nothing is sent to the provider.
   */
  CAPTURE_PRECHECK_ENABLED: bool.default(false),
  /**
   * OC-08d: the leave check (`POST vendor/products/:productId/capture-leave-check`), which reads a scan's stored evidence frames
   * and calls `capture-precheck` once. While false (the default), while either capture ceiling is 0, or while the evidence
   * storage is off, the route answers 503 before reading its body and nothing is sent to the provider.
   */
  CAPTURE_LEAVE_CHECK_ENABLED: bool.default(false),
  /**
   * OC-12 S7a: the test-stack route `POST vendor/product-captures/skeleton` (a guided capture's depth → the measured-skeleton
   * result; it stores nothing and calls no model). While false (the default) it answers 404 before reading its body. Not to
   * be turned on outside the test stack before a server-side OBJECT_CAPTURE consent check is added (OC-12 §13.1, S7).
   */
  PRODUCT_DEPTH_CAPTURE_API_ENABLED: bool.default(false),
  /**
   * OC-19 (owner 2026-12-14): the iPhone Object Capture scan's write routes. While false (the default; the live launch keeps
   * it off) the API refuses with 403 OBJECT_CAPTURE_SCAN_OFF: a phone scan's model upload (`assets/upload` with
   * `captureFacts`, or the old app's fixed `model.usdz` upload from a native client), `POST capture-evidence`, `POST
   * capture-precheck` and `POST capture-leave-check`. A ready model file uploaded from the web panel, the photo model, reads,
   * withdrawals and the admin review stay open. The test stack may set it true.
   */
  OBJECT_CAPTURE_SCAN_ENABLED: bool.default(false),
  /**
   * OC-12 "Onaya gönder", TEST ONLY (owner 2026-11-26; CLO NO-GO for real vendors stays: docs/tasks/capture/OC-12-clo-opinion.md):
   * stores a guided capture for review, for the accounts in PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS only, on the API machine's
   * disk (PRODUCT_CAPTURE_SUBMIT_TEST_DIR), 30 days at most, deleted when the OBJECT_CAPTURE consent is withdrawn. False by
   * default; the API refuses to start with it on when NODE_ENV=production.
   */
  PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED: bool.default(false),
  /** The user ids (UUIDs, comma-separated) that may submit while the test switch is on. Empty (the default) = nobody. */
  PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS: z.string().optional().default('').refine((value) => submitTestUserIdsOf(value) !== null, { message: 'a comma-separated list of user ids (UUIDs)' }),
  /** Where test submissions are kept (default `.capture-submissions-test` beside the API's working directory; git-ignored). */
  PRODUCT_CAPTURE_SUBMIT_TEST_DIR: z.string().optional(),
  /**
   * OC-12 §20.3, TEST ONLY (capture flow v2; CLO NO-GO for real vendors stays): `POST vendor/product-captures/ai`, the two
   * low-cost calls (`recognise`, `guide`, claude-haiku-5-5) for the accounts in PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS only.
   * False by default (the route answers 404); the API refuses to start with it on when NODE_ENV=production, and with it on
   * without OC12_LEDGER.
   */
  PRODUCT_CAPTURE_AI_TEST_ENABLED: bool.default(false),
  /**
   * The ONE OC-12 experiment ledger (the file `packages/photo-model/experiments/oc12/budget.ts` writes; JSON
   * `{entries:[{experiment, usd, at, note}]}`). Every capture AI call reserves its bound there (experiment D4b) before the
   * call and settles it after; it is refused when D4b's 4 USD or the 12 USD total would pass. Required while
   * PRODUCT_CAPTURE_AI_TEST_ENABLED is on.
   */
  OC12_LEDGER: z.string().optional(),
  /**
   * OC-10a (spec D11): the photo model job (`PhotoModelRunner`, the photo-set routes and the "build my model" routes). While
   * false (the default) nothing is enrolled or claimed and rows wait. It also needs AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD and both
   * capture ceilings above 0, S3_REVIEW_BUCKET, the evidence storage, and the OBJECT_CAPTURE text version 2 grantable here.
   */
  PHOTO_MODEL_ENABLED: bool.default(false),
  /**
   * OC-10a part 7 (owner, 2026-11-14: the first opening is the owner's own vendor only): the VendorProfile ids that may start
   * and read a photo-model run, comma-separated, or the single word `all` (OC-36: every vendor). Empty (the default) = nobody,
   * whatever PHOTO_MODEL_ENABLED says. Any other value refuses the start.
   */
  PHOTO_MODEL_VENDOR_IDS: z.string().optional().default('').refine((value) => photoModelVendorIdsOf(value) !== null, { message: "a comma-separated list of vendor profile ids (UUIDs), or the single word 'all'" }),
  /**
   * OC-17 (spec §4): the DETAILED engine (the script agent) of the photo model job. While false (the default) every run is
   * FAST, whatever a start asks for. It needs PHOTO_MODEL_ENABLED and the worker's sculpt sandbox.
   */
  PHOTO_MODEL_DETAILED_ENABLED: bool.default(false),
  /**
   * OC-17 (spec §4): the VendorProfile ids that may start a DETAILED run, comma-separated; for them a start that names no
   * engine is DETAILED; or the single word `all` (OC-36). Empty (the default) = nobody, whatever PHOTO_MODEL_DETAILED_ENABLED says. A vendor must also be in
   * PHOTO_MODEL_VENDOR_IDS to reach the route at all. Any other value refuses the start.
   */
  PHOTO_MODEL_DETAILED_VENDOR_IDS: z.string().optional().default('').refine((value) => photoModelVendorIdsOf(value) !== null, { message: "a comma-separated list of vendor profile ids (UUIDs), or the single word 'all'" }),
  /**
   * OC-17 part A2 (spec §5.3): the absolute path of the forma language reference the DETAILED agent's system prompt ends
   * with: the output of the pinned binary's own `forma spec` (and its topics), as a UTF-8 text file. It is GPL text, so it
   * is not part of this code: the deployment keeps it beside the binary (`infra/vendor/forma/spec-0.4.6.txt` once part B2
   * vendors it). Unset, unreadable or empty: no vendor is offered DETAILED, whatever the switch says.
   */
  PHOTO_MODEL_FORMA_SPEC_PATH: optionalString.pipe(z.string().startsWith('/').optional()),
  /** OC-10a (owner answer 2): correction rounds per product over all of its runs (corrections, answers, added photos). */
  PHOTO_MODEL_MAX_ROUNDS: z.coerce.number().int().min(0).max(100).default(6),
  /** OC-10a (owner answer 2): USD per product over all of its runs, read from the ledger (`operationId = pm-<runId>`). */
  PHOTO_MODEL_PRODUCT_BUDGET_USD: budgetUsd(6),
  /**
   * OC-36: USD one vendor's photo-model rounds may cost in a UTC day, the reserves of its rounds under way included (3.20 for a
   * detailed first round, 1.60 for its correction). At the ceiling a new round answers 503 PHOTO_MODEL_PAUSED before it is
   * charged; a round under way goes on. 0 = no daily ceiling. The monthly ceilings hold beside it.
   */
  // An empty line is the default, never "no ceiling".
  PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD: z.preprocess((value) => (value === '' ? undefined : value), budgetUsd(10)),
  /**
   * OC-10a part 8b (plan rule 35, 2026-11-16): the frame layer (legs, sleds, U bars, thin metal frames) traced in the product
   * photos and fitted to the declared size. While false (the default) a thin frame stays as drafted and every FRAME correction
   * runs as a parts correction (rule 32(f)); true sends the frame call and its fix (prompt version pm-6).
   */
  PHOTO_MODEL_FRAME_FROM_PHOTOS: bool.default(false),
  /**
   * OC-27 (owner decision 2026-12-20): TEST STACKS ONLY, never on the live stack. True adds `failureClass: "CONFIGURATION"`
   * to a vendor's run view when the run failed with a configuration code (a bad or missing provider key, an unpriced model),
   * so the tester's phone and web can say "configuration" instead of "service unavailable" (once that sentence is released
   * in the clients). False (the default): the field is never sent and the view is exactly what it was.
   */
  PHOTO_MODEL_TEST_STACK_REASONS: bool.default(false),
  /**
   * OC-37 §6: e-mails to the vendor when a photo model is ready or its round failed. False (the default): nothing is written
   * down and nothing is sent. Its sentences wait for the owner's reading.
   */
  PHOTO_MODEL_VENDOR_MAIL: bool.default(false),
  /**
   * OC-27 step 1 (spec §4.1): the finish version a DETAILED first round is recorded with. `f1` (the default) is the finish
   * as it was; `f2` adds B1 (the swatch's luminance normalised to the material's colour) and B2 (sign-aware box UVs and grain
   * alignment). New rounds only: a round keeps the version it was recorded with, and a revision keeps its base version's.
   * Enabled only after the owner signs off the re-finished armchair and sehpa renders (OC-27 decision 1).
   * OC-27 §5.0i: `f3` is `f2` with the content guard (a swatch patch holding more than its material is refused, `SWATCH_MIXED`).
   * OC-30 step 1: `f4` is `f3` with the material library. Only a prompt version with material selection (OC-30 step 2) picks
   * library materials in the loop; any other f4 round finishes as f3 and its report says `f4`.
   */
  PHOTO_MODEL_FINISH_VERSION: z.enum(FINISH_VERSION_SETTINGS).default('f1'),
  /** OC-30 step 2: the material library release new `sc-4h`, `sc-5e` and `sc-5f` rounds pick from (its reviewed, AI-pickable rows). */
  MATERIAL_LIBRARY_VERSION: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,31}$/).default('v1'),
  /**
   * OC-30 step 6: the self-hosted product-mask service (`apps/gpu-perception`) that `sc-5f` rounds ask, on a private address, and
   * its key. Unset (the default): no request is made and an `sc-5f` round runs as `sc-5e`.
   */
  PERCEPTION_URL: optionalString.pipe(z.string().url().refine((url) => /^https?:\/\//.test(url), 'http(s) only').optional()),
  PERCEPTION_KEY: optionalString.pipe(z.string().min(24).optional()),
  /**
   * OC-31: `sc-4f` is the default. The 5.6 models refuse a conversation that prunes earlier turns, so `sc-3`, `sc-4a` and `sc-4b`
   * still parse but refuse the start while PHOTO_MODEL_DETAILED_ENABLED is on; runs already recorded with them go on. The
   * finish pairings below are likewise held only while DETAILED is on.
   * OC-27 §4.2a correction 5: the prompt version a new DETAILED run is enrolled with. `sc-3` was the first;
   * `sc-4a` is `sc-3` with `finish`'s colour regions (the overview patches whose measured colour B1 normalises a swatch to
   * under `f2`). A run keeps the version it was enrolled with. Paid runs on `sc-4a` only after the owner signs off the
   * harness renders (spec §4.2a item 7). In production `sc-4a` refuses the start unless PHOTO_MODEL_FINISH_VERSION=f2.
   * OC-27 step 2 part 1: `sc-4b` is `sc-4a` with the construction texts, the worker's `plan` mode (the worker must be
   * deployed first), pieces checked as one part and the embedding probe; in production it needs f2 as `sc-4a` does.
   * OC-27 §5.0c: `sc-4c` is `sc-4b` with each part's shape in `measure` and the per-part form lines; f2 in production too.
   * OC-27 §5.0g: `sc-4d` is `sc-4c` with the declared joints and their probes (API only); f2 in production too.
   * OC-27 §5.0h: `sc-4e` is `sc-4d` with the front photo's marks and the build's outline over it (API only); f2 in production too.
   * OC-30 step 4: `sc-5a` is `sc-4f` with the code-only checks V1 (lines only, API only); f3 or f4 in production, as sc-4f.
   * OC-30 step 5: `sc-5b` is `sc-5a` with the closed-question review; not released (its offline gate did not pass), so production refuses it.
   * OC-30 step 2: `sc-4h` is `sc-4f` whose materials code picks from the library; it needs f4 on every stack.
   * OC-30 integration: `sc-5e` is `sc-5a` with `sc-4h`'s material selection, without `sc-5b`'s review; it needs f4 on every stack.
   * OC-30 step 6: `sc-5f` is `sc-5e` with product masks (`PERCEPTION_URL`); f4 on every stack; not released, so production refuses it.
   * OC-33: `sc-5g` is `sc-5f` with the run control for Claude 5.6; f4 on every stack; released for production in OC-36.
   * OC-40: `sc-5h` is `sc-5g` with each photo's view named to the agent; f4 on every stack.
   */
  PHOTO_MODEL_DETAILED_PROMPT_VERSION: z.enum(DETAILED_PROMPT_VERSION_SETTINGS).default(DETAILED_PROMPT_VERSION_DEFAULT),
  /**
   * OC-27 D1 (owner 2026-12-20, spec §4.4): true lets a COMPLEX round's calls write up to 20 000 output tokens in 300 s
   * (16 000 and 240 s when false, the default). Recorded per round at PREPARE. A call whose larger worst case would cross a
   * monthly AI ceiling that today's call fits under is made at today's limits, so it never makes a run wait.
   */
  PHOTO_MODEL_COMPLEX_LONG_CALLS: bool.default(false),
  /**
   * OC-30 step 0 (owner D9): true refuses an `sc-4f` round's first build once while the front camera is not fitted (§5.0i item
   * 8). Off by default: marks stay optional. Recorded per round at PREPARE.
   */
  PHOTO_MODEL_MARKS_GATE: bool.default(false),
  /**
   * OC-30 step 0 (S0.2.2): a vendor's DETAILED runs past this many in their agent steps wait at PREPARE (the vendor's calls
   * share one lease; batch 1's 5-6 rounds a vendor left conversations idle past the 5-minute cache). All DETAILED rounds; a
   * soft bound (concurrent claims may admit one more). 0, the default, is off: the claim is the one it was.
   */
  PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR: z.coerce.number().int().min(0).max(8).default(0),
  /**
   * OC-29 D and E (spec §7): `lean` runs a DETAILED `sc-4c` round under the lean cost rules: per-message effort changes in the
   * agent's conversation (lower after the first build), the reviewer at medium effort, a COMPLEX round's builds on Sonnet once
   * Opus's table is accepted, and a review escalating only at four differences. `standard` (the default) changes nothing.
   * Recorded per round at PREPARE; rounds of older prompt versions are never lean.
   */
  PHOTO_MODEL_COST_MODE: z.enum(['standard', 'lean']).default('standard'),
  /**
   * OC-08 08b-2 (owner decision 2): the limits of the three-step band a vendor sees beside the advice, as
   * `reshootBelow,goodFrom` (e.g. `45,70`). Empty (the default): no band, the vendor sees the advice only; the owner sets it
   * from the first real scans. It never shows the score and never decides anything. A malformed value refuses the start.
   */
  CAPTURE_JUDGE_BAND_LIMITS: z.string().optional().default('').refine((value) => judgeBandLimitsOf(value) !== 'INVALID', { message: JUDGE_BAND_LIMITS_FORMAT }),
  /**
   * OC-11 part A (owner, 2026-11-16, plan rule 30 a): the score gate. `off` (the default): nothing happens. `watch`: a judged
   * scan the rule would hold is recorded as held (WATCH) and still goes to the admin; the vendor sees nothing new; the
   * confirming judgement near the line is a real model call in this mode too. `on`: such a scan leaves the admin's default
   * list and its vendor is told to shoot again. Every failure, skip, cap or missing judgement lets the scan through.
   * Setting it back to `off` shows every held scan to the admins again (the gate's rollback).
   */
  CAPTURE_REVIEW_GATE: z.enum(['off', 'watch', 'on']).default('off'),
  /** OC-11 part A: the line; a score under it with a major fault of shape is low (owner: 50). */
  CAPTURE_REVIEW_GATE_SCORE: z.coerce.number().int().min(1).max(100).default(50),
  /** OC-11 part A: how long a scan in review may wait for its judgement before it is shown to the admins anyway. */
  CAPTURE_REVIEW_GATE_WAIT_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  /**
   * OC-11 slice 2a (plan rule 32): the AI refinement layer's runner (`CaptureRefineRunner`). Runs exist only where the worker's
   * SCAN_REFINE_ENABLED made them; the runner finishes every run whatever this says. `off` (the default): no call; each run
   * is finalised with its deterministic clean-up (c0). `watch`: the loop runs with real calls and its result is kept for the
   * admin, but the child is made from c0 (no AI-directed change reaches a vendor). `on`: the child is the loop's newest
   * accepted candidate. Needs CAPTURE_JUDGE_ENABLED's storage (review bucket, evidence) and the capture ceilings above 0.
   */
  CAPTURE_REFINE: z.enum(['off', 'watch', 'on']).default('off'),
  /**
   * OC-11: the operation tiers the plan may use. `T1` (clean-up, slice 2a; the default) or `T1,T3` (slice 3: also part
   * replacement, a damaged round tube refitted from the scan's own geometry, accepted only on two agreeing re-checks).
   */
  CAPTURE_REFINE_TIERS: z.enum(['T1', 'T1,T3']).default('T1'),
  /** OC-11 slice 2a (R6.4): APPLY steps of one run at most (accepted or not). */
  CAPTURE_REFINE_MAX_STEPS: z.coerce.number().int().min(1).max(5).default(3),
  /** OC-11 slice 2a (R6.1): how long a run waits for its scan frames to arrive before it is finalised without AI. */
  CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES: z.coerce.number().int().min(1).max(60).default(8),
  /** OC-11 slice 2a (owner, plan rule 33 a): USD one scan's refinement calls may spend, read from the ledger. */
  CAPTURE_REFINE_SCAN_CAP_USD: z.coerce.number().finite().nonnegative().max(10).default(1),
  /** OC-11 slice 2a (owner, plan rule 33 a): scans of one vendor refined with AI per UTC day; the rest are cleaned without AI. */
  CAPTURE_REFINE_VENDOR_DAILY: z.coerce.number().int().min(0).max(1000).default(10),
  /**
   * OC-11 slice 2a (owner, plan rule 33 a): ceiling per UTC month for `capture-refine` calls, inside the capture ceiling (the
   * smaller of the two binds; no start-time cross-check, since the capture ceiling's default is 0). After it, scans are
   * cleaned without AI.
   */
  CAPTURE_REFINE_MONTHLY_BUDGET_USD: budgetUsd(120),
  /** DEPRECATED (AI-12 F5): no longer read; the per-plan `aiDailyAttempts` column decides. Accepted so an old .env still boots. */
  AI_PROPOSAL_DAILY_ATTEMPTS: z.unknown().optional(),
  /** Distinct text-to-room drafts one user may start per UTC day, whether or not they produced a room (AI-05). */
  AI_DRAFT_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
  /** DEPRECATED (AI-12 F5): no longer read; the per-plan `aiMonthlyCostCapCents` column decides. Accepted so an old .env still boots. */
  AI_USER_MONTHLY_BUDGET_USD: z.unknown().optional(),
  /**
   * AI-19 F: development aid, empty = off. An absolute directory outside any git checkout where the API writes the solver input of
   * each proposal's kept solve (ids and numbers only, newest 50 kept), so a phone run can be re-solved at $0. Refused in production.
   */
  AI_CAPTURE_LAYOUT_DIR: z.string().trim().optional().default(''),

  /**
   * AI-29 feature flags. They are read straight from process.env (`seatingGroupsEnabled`), and @nestjs/config copies only the keys
   * this schema keeps into process.env, so without these two lines a value in .env never reached the code and the flag stayed off.
   * Plain strings on purpose: the readers accept 1/true/on, the `bool` transform would reject `on`.
   */
  AI_SEATING_GROUPS: z.string().optional(),
  AI_SEATING_GENERATOR: z.string().optional(),
  /**
   * AI-30 Y2: the chat's targeted move (moveTargets/moveItemIds/moveReference* in propose_rearrange, the server referent resolver and the
   * lock), read straight from process.env by `targetedMoveEnabled` like the flags above (hence a plain string: unset = ON (owner decision 2026-12-09), 1/true/on = on, 0/false/off = the kill switch).
   * Independent of AI_SEATING_GROUPS, which gates only the seating generator/archetypes.
   */
  AI_TARGETED_MOVE: z.string().optional(),
  /**
   * AI-31 design rules: `off` (default; no resolver call, no evaluation), `shadow` (measured and reported to an observer only) or
   * `active` (a rule may steer a generator, and only with AI_SEATING_GROUPS on). Read by `designRulesMode` from process.env.
   * AI_DESIGN_RULES_OVERRIDES ("id:mode,id:mode") is bench/local only.
   */
  AI_DESIGN_RULES: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v), z.enum(['off', 'shadow', 'active']).default('off')),
  AI_DESIGN_RULES_OVERRIDES: z.string().optional(),
  /**
   * AI-31 D3: with 1/true/on the relations prompt gives every moved item its current pose (`now`: centreM, wall, faces) and one line saying
   * it is context, not a constraint. Read from process.env by `relationsContextEnabled`; default off (the request is then byte-identical).
   */
  AI_RELATIONS_CONTEXT: z.string().optional(),
  /**
   * AI-33 Phase 2 relation graph: `off` (default; nothing built) or `shadow` (the Spatial Relationship Graph is built and evaluated on the
   * final layout for a dev/bench observer only; it never changes placement, a score or the response). Any other value (including
   * `active`, reserved for Phase 3) is rejected at startup (`strictModeFlag`, owner decision 5: "AI_RELATION_GRAPH must be one of
   * off|shadow (got 'active')"). Read by `relationGraphMode` (apps/api/src/ai/propose/relation-graph.ts) from the process.env this schema
   * validated at boot; independent of AI_DESIGN_RULES.
   */
  AI_RELATION_GRAPH: strictModeFlag('AI_RELATION_GRAPH', ['off', 'shadow'], 'off'),
  /**
   * AI-33 Phase 3 global layout score: `off` (default; no candidate pool is built, byte-identical behaviour), `shadow` (the route-level
   * candidates of a proposal are ranked by the Global Layout Objective and traced for a dev/bench observer only; never changes the
   * response) or `experimental` (the objective's winner replaces the legacy winner, with or without an observer). Strict
   * (`strictModeFlag`): any other value fails startup ("AI_GLOBAL_LAYOUT_SCORE must be one of off|shadow|experimental (got '<value>')").
   * `experimental` is dev / bench only (O1): rejected at startup when NODE_ENV=production. Read by `globalLayoutScoreMode`
   * (apps/api/src/ai/propose/candidate-pool.ts); independent of AI_RELATION_GRAPH and AI_DESIGN_RULES.
   */
  AI_GLOBAL_LAYOUT_SCORE: strictModeFlag('AI_GLOBAL_LAYOUT_SCORE', ['off', 'shadow', 'experimental'], 'off'),
  /** Hierarchical search defaults to off. Production allows shadow evaluation only. */
  AI_HIERARCHICAL_LAYOUT: strictModeFlag('AI_HIERARCHICAL_LAYOUT', ['off', 'shadow', 'experimental'], 'off'),
  /**
   * S1.4 targeted executor (apps/api/src/ai/propose/targeted-executor.ts): `on` (DEFAULT when unset, owner decision 2026-12-09), `off` (the kill switch; byte-identical to the pre-executor behaviour), `shadow` (the legacy
   * path decides, the executor runs on the side and only a trace comparison is recorded) or `on` (a fully specified canonical targeted move
   * is executed directly: no A5 call, independent of AI_HIERARCHICAL_LAYOUT). Strict: any other value fails startup. Unlike the experimental
   * flags above, `on` is allowed in production (it is the production execution path for structured destinations) and is the default; set `off` to switch it off.
   */
  AI_TARGETED_EXECUTOR: strictModeFlag('AI_TARGETED_EXECUTOR', ['off', 'shadow', 'on'], 'on'),
  /**
   * S2.3 coordinated multi-action plan executor (apps/api/src/ai/propose/plan-proposal.ts): `on` (DEFAULT when unset; the plan result is returned), `off` (the kill switch; the chat tool does not
   * advertise `actions` and `POST .../ai/propose` refuses a `plan` with 400 PLAN_EXECUTOR_DISABLED, no fallback), `shadow` (the plan
   * is validated and executed on the server and the trace observed, but the response carries no scene) or `on` (the plan result is
   * returned). Strict: any other value fails startup. Allowed in production (owner decision 2026-12-09; `off` is the kill switch).
   */
  AI_SEMANTIC_CORRECTION: strictModeFlag('AI_SEMANTIC_CORRECTION', ['off', 'on'], 'off'),
  AI_ACTION_PLAN_EXECUTOR: strictModeFlag('AI_ACTION_PLAN_EXECUTOR', ['off', 'shadow', 'on'], 'on'),
  /** S3.3: deterministic tool-input normalisation + bounded recovery of recoverable tool-contract errors (shares the semantic correction budget). ON by default, also in production (owner decision 2026-12-09); `off` is the kill switch. */
  AI_TOOL_RECOVERY: strictModeFlag('AI_TOOL_RECOVERY', ['off', 'on'], 'on'),
  /** RD-1: the chat tool `propose_room_design` (whole-room design card that opens the editor's "Odayı tasarla" review). `off`: tool list, tool descriptions and system prompt are byte-identical to before. Default `on` (owner decision 2026-12-18). */
  AI_CHAT_ROOM_DESIGN: strictModeFlag('AI_CHAT_ROOM_DESIGN', ['off', 'on'], 'on'),
  /** RD-3: style-aware candidate ranking for FULL_ROOM (`ai/propose/style-ranking.ts`). `off`: the pipeline, fixtures and snapshots are byte-identical (default `on`, owner decision 2026-12-18); `shadow`: the ranking is computed and recorded in the proposal trace only, the response is unchanged; `on`: the ranked pool feeds selection. */
  AI_STYLE_RANKING: strictModeFlag('AI_STYLE_RANKING', ['off', 'shadow', 'on'], 'on'),
  /** RD-4: whole-room completeness for FULL_ROOM (`ai/propose/room-core.ts`): a prompt variant that asks for a complete, livable room, a deterministic core-category backfill and a rug size filter. `off`: prompt bytes, slots and hashes are unchanged. Default `on` (owner decision 2026-12-18). */
  AI_ROOM_COMPLETENESS: strictModeFlag('AI_ROOM_COMPLETENESS', ['off', 'on'], 'on'),
  /** S3.3: bounded geometric replanning inside the plan executor's single budget; replanned results are approval-gated. Dev/test only. */
  AI_PLAN_REPLAN: strictModeFlag('AI_PLAN_REPLAN', ['off', 'on'], 'off'),
  /**
   * S4.5 Phase B: the development-only materialized layout-alternatives routes (`/designs/:id/ai/layout-alternatives`). `off` (default):
   * every route is 404 before any work. `on` is dev/test only and is rejected at startup when NODE_ENV=production.
   */
  AI_DESIGN_ALTERNATIVES_DEV: strictModeFlag('AI_DESIGN_ALTERNATIVES_DEV', ['off', 'on'], 'off'),

  /**
   * Worker threads that run the AI layout solver off the API event loop. Unset or empty = max(1, min(2, CPUs - 1)) (computed by
   * `AppConfigService.aiSolver`); 0 = solve inline on the event loop. At most 16.
   */
  AI_SOLVER_WORKERS: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.coerce.number().int().min(0).max(16).optional()),
  /** Longest one solve may run on a worker before the worker is terminated and replaced (the solve then fails like a spent deadline). */
  AI_SOLVER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),

  ASSET_MAX_TRIANGLES: z.coerce.number().int().default(50_000),
  ASSET_MAX_FILE_BYTES: z.coerce
    .number()
    .int()
    .default(5 * 1024 * 1024),
  ASSET_MAX_TEXTURE_PX: z.coerce.number().int().default(2048),

  ADMIN_EMAIL: z.string().email().default('admin@keyif.local'),
  // Read only by the dev seed (prisma/seed.ts) and `bootstrap/cli.js --create-admin`; no default, blank means unset.
  ADMIN_PASSWORD: optionalString,
}).superRefine((env, ctx) => {
  if (env.CUSTOM_STORAGE_ENABLED && !env.CUSTOM_FURNITURE_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['CUSTOM_STORAGE_ENABLED'], message: 'needs CUSTOM_FURNITURE_ENABLED=true (storage runs are CV3 custom furniture)' });
  }
  for (const problem of privateStorageProblems(env)) ctx.addIssue({ code: 'custom', path: [problem.path], message: problem.message });
  if (env.NODE_ENV === 'production' && env.PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED'], message: 'is a test-stack switch and cannot be on when NODE_ENV=production (CLO NO-GO for real vendors)' });
  }
  if (env.NODE_ENV === 'production' && env.PRODUCT_CAPTURE_AI_TEST_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['PRODUCT_CAPTURE_AI_TEST_ENABLED'], message: 'is a test-stack switch and cannot be on when NODE_ENV=production (CLO NO-GO for real vendors)' });
  }
  if (env.NODE_ENV === 'production' && env.PHOTO_MODEL_TEST_STACK_REASONS) {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_TEST_STACK_REASONS'], message: 'is a test-stack switch and cannot be on when NODE_ENV=production (the live vendor view must stay unchanged)' });
  }
  // OC-27 (review of step 1): sc-4a's colour regions only do anything under f2 (B1 measures them); on f1 the agent would be
  // asked for regions that are never used, so production refuses the pair.
  // OC-27 step 2: sc-4b, sc-4c, sc-4d and sc-4e keep sc-4a's colour regions, so the same rule holds for them.
  // OC-31: a version that prunes cannot start a run on the 5.6 models. This and the pairings are asked only while DETAILED is on:
  // the default version needs f3, and an API without DETAILED must start with neither set.
  const detailed = env.PHOTO_MODEL_DETAILED_ENABLED;
  const prunes = (DETAILED_PROMPT_VERSIONS_PRUNING as readonly string[]).includes(env.PHOTO_MODEL_DETAILED_PROMPT_VERSION);
  if (detailed && prunes) {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: `${env.PHOTO_MODEL_DETAILED_PROMPT_VERSION} cannot start new runs on Claude 5.6 (it edits earlier turns, which the API refuses); set sc-4c or later, or remove the line for the default sc-4f` });
  }
  const pairs = env.NODE_ENV === 'production' && detailed && !prunes;
  // OC-27 §5.0i: f3 is f2 with the content guard, so it holds the rule too; OC-30: so does f4 (f3 with the library).
  if (pairs && env.PHOTO_MODEL_FINISH_VERSION !== 'f2' && env.PHOTO_MODEL_FINISH_VERSION !== 'f3' && env.PHOTO_MODEL_FINISH_VERSION !== 'f4') {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: `${env.PHOTO_MODEL_DETAILED_PROMPT_VERSION} needs PHOTO_MODEL_FINISH_VERSION=f2 (or f3, f4) when NODE_ENV=production (its colour regions are used only by the f2 finish)` });
  }
  // OC-27 §5.0i, OC-30 steps 0 and 4: production pairs sc-4f, and sc-5a (sc-4f with the V1 checks), with f3's swatch content guard;
  // f4 is f3 with the material library, so it carries the guard too.
  const version = env.PHOTO_MODEL_DETAILED_PROMPT_VERSION;
  if (pairs && DETAILED_PROMPT_VERSIONS_NEEDING_F3.includes(version) && env.PHOTO_MODEL_FINISH_VERSION !== 'f3' && env.PHOTO_MODEL_FINISH_VERSION !== 'f4') {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: `${version} needs PHOTO_MODEL_FINISH_VERSION=f3 (or f4) when NODE_ENV=production (the two are released together)` });
  }
  // OC-30 step 2: sc-4h, sc-5e and sc-5f ask for regions that only f4's library uses, on every stack (OC-31: while DETAILED is on, as every pairing).
  if (detailed && DETAILED_PROMPT_VERSIONS_NEEDING_F4.includes(version) && env.PHOTO_MODEL_FINISH_VERSION !== 'f4') {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: `${version} needs PHOTO_MODEL_FINISH_VERSION=f4 (its materials come from the library)` });
  }
  // OC-30 step 5: the closed-question review has not passed its offline gate nor paid measurement R: test stacks only. A refusal,
  // not a pairing: asked whether DETAILED is on or not (nothing defaults to it).
  if (env.NODE_ENV === 'production' && env.PHOTO_MODEL_DETAILED_PROMPT_VERSION === 'sc-5b') {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: 'sc-5b is not released for NODE_ENV=production (OC-30 step 5: its gates have not passed)' });
  }
  // OC-30 step 6: no box of the classifier's has been measured yet: test stacks only.
  if (env.NODE_ENV === 'production' && env.PHOTO_MODEL_DETAILED_PROMPT_VERSION === 'sc-5f') {
    ctx.addIssue({ code: 'custom', path: ['PHOTO_MODEL_DETAILED_PROMPT_VERSION'], message: 'sc-5f is not released for NODE_ENV=production (OC-30 step 6: the product boxes are not measured)' });
  }
  if (env.PERCEPTION_URL && !env.PERCEPTION_KEY) {
    ctx.addIssue({ code: 'custom', path: ['PERCEPTION_KEY'], message: 'is required with PERCEPTION_URL' });
  }
  if (env.PRODUCT_CAPTURE_AI_TEST_ENABLED && !env.OC12_LEDGER?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['OC12_LEDGER'], message: 'is required while PRODUCT_CAPTURE_AI_TEST_ENABLED is on (the one OC-12 experiment ledger)' });
  }
  // Review 5: one ledger, never a second one by accident: an absolute path ending in ledger.json (the scripts' file,
  // <repo>/oc12-experiments-out/ledger.json, is the one to give).
  if (env.OC12_LEDGER?.trim() && !(env.OC12_LEDGER.startsWith('/') && env.OC12_LEDGER.endsWith('/ledger.json'))) {
    ctx.addIssue({ code: 'custom', path: ['OC12_LEDGER'], message: 'must be an absolute path to the one ledger.json (<repo>/oc12-experiments-out/ledger.json)' });
  }

  for (const key of ['PARTNER_PUBLIC_URL', 'ADMIN_PUBLIC_URL'] as const) {
    if (env.NODE_ENV === 'production' && env[key]?.startsWith('http:')) ctx.addIssue({ code: 'custom', path: [key], message: 'must use https in production' });
  }
  if (env.NODE_ENV === 'production' && env.PAYMENTS_ENABLED === 'true') {
    ctx.addIssue({ code: 'custom', path: ['PAYMENTS_ENABLED'], message: 'must stay false in production until a checkout exists' });
  }
  if ((env.COMMERCE_NEW_BUYER_AGE_HOURS === 0) !== (env.COMMERCE_NEW_BUYER_LIMIT_MINOR === '0')) {
    ctx.addIssue({ code: 'custom', path: ['COMMERCE_NEW_BUYER_LIMIT_MINOR'], message: 'configure both new buyer limits or set both to zero' });
  }
  if (env.NODE_ENV === 'production' && env.COMMERCE_ENABLED === 'on') {
    ctx.addIssue({ code: 'custom', path: ['COMMERCE_ENABLED'], message: 'must stay off in production during S8 sandbox development' });
  }
  if (env.NODE_ENV === 'production' && env.IYZICO_SANDBOX_ENABLED === 'on') {
    ctx.addIssue({ code: 'custom', path: ['IYZICO_SANDBOX_ENABLED'], message: 'sandbox is unavailable in production' });
  }
  if (env.IYZICO_SANDBOX_CHECKOUT_READY === 'on') {
    ctx.addIssue({ code: 'custom', path: ['IYZICO_SANDBOX_CHECKOUT_READY'], message: 'checkout requires compensation handling and sandbox verification' });
  }
  if (env.IYZICO_SANDBOX_ENABLED === 'on') {
    const required = [
      'IYZICO_SANDBOX_ACCOUNT_ID', 'IYZICO_SANDBOX_API_KEY', 'IYZICO_SANDBOX_SECRET_KEY',
      'IYZICO_SANDBOX_CALLBACK_ORIGIN', 'IYZICO_SANDBOX_PAYLOAD_KEY',
    ] as const;
    for (const name of required) {
      if (!env[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'required for enabled sandbox' });
    }
    if (env.STEP_UP !== 'enforce') {
      ctx.addIssue({ code: 'custom', path: ['STEP_UP'], message: 'enforce is required for sandbox vendor enrollment' });
    }
    const web = URL.canParse(env.WEB_PUBLIC_URL) ? new URL(env.WEB_PUBLIC_URL) : null;
    const host = web?.hostname.replace(/\.$/, '') ?? '';
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
    if (!web || (web.protocol !== 'https:' && !(web.protocol === 'http:' && local)) ||
      web.username || web.password || host === 'renoda.app' || host.endsWith('.renoda.app')) {
      ctx.addIssue({ code: 'custom', path: ['WEB_PUBLIC_URL'], message: 'sandbox requires a non-live web origin' });
    }
  }
  if (env.NODE_ENV === 'production' && !env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY'], message: 'is required in production (>= 32 characters, kept for as long as consent evidence is kept)' });
  }
  if (env.APP_ADMIN_AREAS) {
    const { areas, unknown } = parseAdminAreas(env.APP_ADMIN_AREAS);
    if (unknown.length > 0) ctx.addIssue({ code: 'custom', path: ['APP_ADMIN_AREAS'], message: `unknown area(s): ${unknown.join(', ')}` });
    else if (areas.length === 0) ctx.addIssue({ code: 'custom', path: ['APP_ADMIN_AREAS'], message: 'names no area' });
  }
  if (env.AUTH_NEW_DEVICE_MAIL === 'on' && env.AUTH_EVENTS !== 'on') {
    ctx.addIssue({ code: 'custom', path: ['AUTH_NEW_DEVICE_MAIL'], message: 'needs AUTH_EVENTS=on (the new-device check reads the sign-in records)' });
  }
  if ((env.MFA_ADMIN !== 'off' || env.MFA_VENDOR !== 'off') && !env.MFA_ENCRYPTION_KEY) {
    ctx.addIssue({ code: 'custom', path: ['MFA_ENCRYPTION_KEY'], message: 'is required while MFA_ADMIN or MFA_VENDOR is not off (>= 32 characters)' });
  }
  if (env.MFA_ENCRYPTION_KEY_PREVIOUS && env.MFA_ENCRYPTION_KEY_PREVIOUS === env.MFA_ENCRYPTION_KEY) {
    ctx.addIssue({ code: 'custom', path: ['MFA_ENCRYPTION_KEY_PREVIOUS'], message: 'must differ from MFA_ENCRYPTION_KEY' });
  }
  if (env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS && env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS === env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS'], message: 'must differ from CONSENT_EVIDENCE_HMAC_KEY' });
  }
  if (env.NODE_ENV === 'production' && env.AI_HIERARCHICAL_LAYOUT === 'experimental') {
    ctx.addIssue({ code: 'custom', path: ['AI_HIERARCHICAL_LAYOUT'], message: 'AI_HIERARCHICAL_LAYOUT=experimental is dev/bench only' });
  }
  if (env.NODE_ENV === 'production' && env.AI_SEMANTIC_CORRECTION === 'on') {
    ctx.addIssue({ code: 'custom', path: ['AI_SEMANTIC_CORRECTION'], message: 'AI_SEMANTIC_CORRECTION=on is dev/test only' });
  }
  for (const flag of ['AI_PLAN_REPLAN', 'AI_DESIGN_ALTERNATIVES_DEV'] as const) {
    if (env.NODE_ENV === 'production' && env[flag] === 'on') ctx.addIssue({ code: 'custom', path: [flag], message: `${flag}=on is dev/test only` });
  }
  if (env.NODE_ENV === 'production' && env.AI_GLOBAL_LAYOUT_SCORE === 'experimental') {
    ctx.addIssue({ code: 'custom', path: ['AI_GLOBAL_LAYOUT_SCORE'], message: "AI_GLOBAL_LAYOUT_SCORE=experimental is dev/bench only and is not allowed when NODE_ENV=production (use off or shadow)" });
  }
});

export type Env = z.infer<typeof envSchema>;

export const DEPRECATED_AI_ENV = ['AI_PROPOSAL_DAILY_ATTEMPTS', 'AI_USER_MONTHLY_BUDGET_USD'] as const;

/** AI-12 F5: one line naming the deprecated AI limit variables that are set (non-empty), or null when none is. */
export function deprecatedAiEnvWarning(raw: Record<string, unknown>): string | null {
  const set = DEPRECATED_AI_ENV.filter((k) => raw[k] !== undefined && String(raw[k]).trim() !== '');
  if (set.length === 0) return null;
  return `Deprecated and ignored: ${set.join(', ')}. AI daily attempts and the per-user monthly cost cap are per plan now (admin plan screen); remove them from .env.`;
}

/** OC-04: the capture model settings (names only, never values) that name a model missing from the price table. */
export function unpricedCaptureModelSettings(env: Pick<Env, (typeof CAPTURE_MODEL_SETTINGS)[number]>): string[] {
  return CAPTURE_MODEL_SETTINGS.filter((name) => !isAiModelUsable(env[name]));
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const captureError = layoutCaptureDirError(result.data.AI_CAPTURE_LAYOUT_DIR, result.data.NODE_ENV);
  if (captureError) throw new Error(`Invalid environment configuration:\n  AI_CAPTURE_LAYOUT_DIR: ${captureError}`);
  // OC-04 D2 (one hard total): the capture ceiling lies inside the whole-app ceiling.
  if (result.data.AI_CAPTURE_MONTHLY_BUDGET_USD > result.data.AI_MONTHLY_BUDGET_USD) {
    throw new Error('Invalid environment configuration:\n  AI_CAPTURE_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD (one shared AI budget)');
  }
  // OC-10a part 5: the build ceiling is a share of the capture ceiling, never a second budget beside it.
  if (result.data.AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD > result.data.AI_CAPTURE_MONTHLY_BUDGET_USD) {
    throw new Error('Invalid environment configuration:\n  AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD: must not exceed AI_CAPTURE_MONTHLY_BUDGET_USD (the build ceiling is inside the capture ceiling)');
  }

  // AI-30: the chat ceiling lies inside the whole-app ceiling too.
  if (result.data.AI_CHAT_MONTHLY_BUDGET_USD !== undefined && result.data.AI_CHAT_MONTHLY_BUDGET_USD > result.data.AI_MONTHLY_BUDGET_USD) {
    throw new Error('Invalid environment configuration:\n  AI_CHAT_MONTHLY_BUDGET_USD: must not exceed AI_MONTHLY_BUDGET_USD (one shared AI budget)');
  }
  // OC-05: names settings only, never their values.
  const evidenceError = evidenceStorageError(result.data, raw.S3_REVIEW_BUCKET);
  if (evidenceError) throw new Error(`Invalid environment configuration:\n  ${evidenceError}`);
  const unpriced = unpricedCaptureModelSettings(result.data);
  if (unpriced.length > 0) {
    new Logger('Config').error(`Not an approved priced model: ${unpriced.join(', ')}. Capture calls on it fail with AI_MODEL_UNPRICED; the other AI features are unaffected.`);
  }
  const deprecated = deprecatedAiEnvWarning(raw);
  if (deprecated) new Logger('Config').warn(deprecated);
  return result.data;
}
