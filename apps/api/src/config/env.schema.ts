import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { isAiModelUsable } from '../ai/ai-pricing';
import { JUDGE_BAND_LIMITS_FORMAT, judgeBandLimitsOf } from '../capture-ai/judge-band';
import { evidenceStorageError } from './evidence-storage';
import { layoutCaptureDirError } from './layout-capture-dir';
import { privateStorageProblems } from './private-storage.config';

/** Empty or blank counts as unset (compose passes `${X:-}` as an empty string). */
const optionalString = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

/** Largest accepted value of a monthly AI budget setting, in USD: far above any real budget, far below an unlimited one. */
export const AI_BUDGET_MAX_USD = 100_000;
/** A monthly USD ceiling. An empty value coerces to 0 (fail closed: blocked, or capture off). */
const budgetUsd = (fallback: number) => z.coerce.number().finite().nonnegative().max(AI_BUDGET_MAX_USD).default(fallback);
const captureModel = (fallback: string) => z.string().trim().optional().transform((v) => v || fallback);
const CAPTURE_MODEL_SETTINGS = ['AI_CAPTURE_PRECHECK_MODEL', 'AI_CAPTURE_BUILD_MODEL', 'AI_CAPTURE_JUDGE_MODEL', 'AI_CAPTURE_REFINE_MODEL'] as const;


const VENDOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** OC-10a part 7: `PHOTO_MODEL_VENDOR_IDS` as a list (lower case, no repeats); null when an entry is not a UUID. Empty = nobody. */
/** OC-12: the test submit allow-list, or null when it is not a list of UUIDs (lower-cased, de-duplicated). */
export function submitTestUserIdsOf(value: string): string[] | null {
  const ids = value.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean);
  return ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) ? [...new Set(ids)] : null;
}

export function photoModelVendorIdsOf(value: string | undefined): string[] | null {
  const ids = (value ?? '').split(',').map((id) => id.trim().toLowerCase()).filter((id) => id.length > 0);
  return ids.every((id) => VENDOR_ID.test(id)) ? [...new Set(ids)] : null;
}

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  API_PORT: z.coerce.number().int().positive().default(3000),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  WEB_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /** Set to false only on a developer machine to run browser E2E suites; ignored in production. */
  RATE_LIMIT_ENABLED: bool.default(true),
  /** CV2-09 activation gate: while false every product/design read resolves recess depth 0 (inert); turn on per environment only after the editor and renderer shipped. */
  RECESS_ENABLED: bool.default(false),
  /** CV3 custom furniture: while false, new or changed CV3 scene content is refused (422 FEATURE_DISABLED); unchanged stored content stays saveable. */
  CUSTOM_FURNITURE_ENABLED: bool.default(false),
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
   * LV-8k wall thickness: while false, a new or changed `thickness` of a room wall (`PATCH /rooms/:id` `wallThickness`) is refused
   * (422 FEATURE_DISABLED); clearing a value (`null`) and round-trips (the stored value sent again) are always allowed. Stored thicknesses
   * are kept on every PATCH whatever the flag. Roll back by flag, never by reverting the API (an older zod strips the field).
   */
  WALL_THICKNESS_ENABLED: bool.default(false),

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

  MAPTILER_API_KEY: z.string().optional().default(''),
  AI_MODEL: z.string().min(1).default('claude-haiku-5-5'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  /** Empty = the SDK's own default host. Deliberately NOT the SDK's ANTHROPIC_BASE_URL, so a stray env var cannot redirect the key. */
  AI_BASE_URL: z.union([z.literal(''), z.string().url()]).optional().default(''),
  /**
   * Ceiling for every AI call per UTC month, capture included, summed from ai_calls.cost_micro_usd (AI-04 gate, S-3; OC-04 D2: one
   * hard total). 0 blocks all calls. At most AI_BUDGET_MAX_USD so a typo cannot make the ceiling effectively unlimited.
   */
  AI_MONTHLY_BUDGET_USD: budgetUsd(20),
  /**
   * OC-04 capture models: trimmed, empty = the default. Not refused at start (a bad value must not stop the API): an unpriced
   * model is logged once at start by name and fails each capture call on it with AI_MODEL_UNPRICED.
   */
  AI_CAPTURE_PRECHECK_MODEL: captureModel('claude-haiku-5-5'),
  /** Model of `capture-build` and `capture-review`. */
  AI_CAPTURE_BUILD_MODEL: captureModel('claude-opus-5-5'),
  AI_CAPTURE_JUDGE_MODEL: captureModel('claude-opus-5-5'),
  /** OC-11 slice 2a: model of `capture-refine` (the refinement layer's INSPECT call). */
  AI_CAPTURE_REFINE_MODEL: captureModel('claude-opus-5-5'),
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
   * and read a photo-model run, comma-separated. Empty (the default) = nobody, whatever PHOTO_MODEL_ENABLED says. A value that
   * is not a list of UUIDs refuses the start.
   */
  PHOTO_MODEL_VENDOR_IDS: z.string().optional().default('').refine((value) => photoModelVendorIdsOf(value) !== null, { message: 'a comma-separated list of vendor profile ids (UUIDs)' }),
  /**
   * OC-17 (spec §4): the DETAILED engine (the script agent) of the photo model job. While false (the default) every run is
   * FAST, whatever a start asks for. It needs PHOTO_MODEL_ENABLED and the worker's sculpt sandbox.
   */
  PHOTO_MODEL_DETAILED_ENABLED: bool.default(false),
  /**
   * OC-17 (spec §4): the VendorProfile ids that may start a DETAILED run, comma-separated; for them a start that names no
   * engine is DETAILED. Empty (the default) = nobody, whatever PHOTO_MODEL_DETAILED_ENABLED says. A vendor must also be in
   * PHOTO_MODEL_VENDOR_IDS to reach the route at all. A value that is not a list of UUIDs refuses the start.
   */
  PHOTO_MODEL_DETAILED_VENDOR_IDS: z.string().optional().default('').refine((value) => photoModelVendorIdsOf(value) !== null, { message: 'a comma-separated list of vendor profile ids (UUIDs)' }),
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
   * OC-10a part 8b (plan rule 35, 2026-11-16): the frame layer (legs, sleds, U bars, thin metal frames) traced in the product
   * photos and fitted to the declared size. While false (the default) a thin frame stays as drafted and every FRAME correction
   * runs as a parts correction (rule 32(f)); true sends the frame call and its fix (prompt version pm-6).
   */
  PHOTO_MODEL_FRAME_FROM_PHOTOS: bool.default(false),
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

  PLAN_FREE_USER_ROOMS: z.coerce.number().int().default(3),
  PLAN_FREE_USER_DESIGNS: z.coerce.number().int().default(3),
  PLAN_FREE_USER_PLACEMENTS: z.coerce.number().int().default(100),
  PLAN_FREE_VENDOR_LISTINGS: z.coerce.number().int().default(10),

  ASSET_MAX_TRIANGLES: z.coerce.number().int().default(50_000),
  ASSET_MAX_FILE_BYTES: z.coerce
    .number()
    .int()
    .default(5 * 1024 * 1024),
  ASSET_MAX_TEXTURE_PX: z.coerce.number().int().default(2048),

  ADMIN_EMAIL: z.string().email().default('admin@keyif.local'),
  ADMIN_PASSWORD: z.string().min(8).default('admin12345'),
}).superRefine((env, ctx) => {
  for (const problem of privateStorageProblems(env)) ctx.addIssue({ code: 'custom', path: [problem.path], message: problem.message });
  if (env.NODE_ENV === 'production' && env.PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED'], message: 'is a test-stack switch and cannot be on when NODE_ENV=production (CLO NO-GO for real vendors)' });
  }
  if (env.NODE_ENV === 'production' && env.PRODUCT_CAPTURE_AI_TEST_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['PRODUCT_CAPTURE_AI_TEST_ENABLED'], message: 'is a test-stack switch and cannot be on when NODE_ENV=production (CLO NO-GO for real vendors)' });
  }
  if (env.PRODUCT_CAPTURE_AI_TEST_ENABLED && !env.OC12_LEDGER?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['OC12_LEDGER'], message: 'is required while PRODUCT_CAPTURE_AI_TEST_ENABLED is on (the one OC-12 experiment ledger)' });
  }
  // Review 5: one ledger, never a second one by accident: an absolute path ending in ledger.json (the scripts' file,
  // <repo>/oc12-experiments-out/ledger.json, is the one to give).
  if (env.OC12_LEDGER?.trim() && !(env.OC12_LEDGER.startsWith('/') && env.OC12_LEDGER.endsWith('/ledger.json'))) {
    ctx.addIssue({ code: 'custom', path: ['OC12_LEDGER'], message: 'must be an absolute path to the one ledger.json (<repo>/oc12-experiments-out/ledger.json)' });
  }
  if (env.NODE_ENV === 'production' && !env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY'], message: 'is required in production (>= 32 characters, kept for as long as consent evidence is kept)' });
  }
  if (env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS && env.CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS === env.CONSENT_EVIDENCE_HMAC_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS'], message: 'must differ from CONSENT_EVIDENCE_HMAC_KEY' });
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
