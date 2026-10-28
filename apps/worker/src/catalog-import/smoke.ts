import {
  assertEmbeddedSeedData,
  loadSeedMetadata,
  planSeedImport,
  SEED_IMPORT_PINS,
  verifySeedInputs,
} from '@keyif/catalog-manifest/seed-import';
import { resolveProfile } from './profile.js';
import { SMOKE_FIXTURE } from './testing/smoke-fixture.js';

/**
 * CV2-05h (R2-5). Two DB-free, network-free, file-free checks the built image runs before an operator trusts it
 * (`verify --self-check`, `verify --smoke`). Both print stable facts only and throw stable codes.
 */

/**
 * `verify --self-check`: the image carries exactly the reviewed data. Hashes the embedded `seed-data` bytes against
 * the real `SEED_IMPORT_PINS`, loads the committed seed metadata and height maps against their pins and derives the
 * upload plan from them (its digest is the one the owner approves for 05c).
 */
export function selfCheck(env: Record<string, string | undefined>) {
  assertEmbeddedSeedData();
  const metadata = loadSeedMetadata();
  const plan = planSeedImport({ metadata, imageFormats: {} });
  const commit = env.GIT_SHA ?? null;
  return {
    ok: true,
    mode: 'self-check',
    gitSha: commit && /^[a-f0-9]{7,40}$/.test(commit) ? commit : null,
    pins: {
      selection: SEED_IMPORT_PINS.selection.sha256,
      categoryRoles: SEED_IMPORT_PINS.categoryRolesSha256,
      canonicalLeaves: SEED_IMPORT_PINS.canonicalLeavesSha256,
      defaults: SEED_IMPORT_PINS.defaultsSha256,
      seedMetadata: metadata.sha256,
      seedHeightMaps: metadata.heightMapsSha256,
    },
    records: metadata.file.records.length,
    objects: plan.uploadPlan.length,
    bytes: plan.uploadPlan.reduce((n, o) => n + o.bytes, 0),
    uploadPlanSha256: plan.uploadPlanSha256,
  };
}

const code = (work: () => unknown): string => {
  try {
    work();
    return 'no_error';
  } catch (error) {
    return error instanceof Error ? error.message : 'non_error';
  }
};

/** Fake credentials, never printed; only the shape of a live container environment. */
const LIVE_ENV = {
  DATABASE_URL: 'postgresql://smoke:smoke@postgres:5432/keyif?schema=public',
  S3_BUCKET: 'renoda-demo',
  ASSET_PUBLIC_URL: 'https://assets.renoda.app',
  CATALOG_IMPORT_LIVE: '1',
};
const ACK_SHA = 'a'.repeat(64);

/**
 * `verify --smoke`: runs `verifySeedInputs` and `planSeedImport` on the synthetic 3-family fixture with synthetic
 * pins, proves the real pins refuse that fixture and a flipped byte, and exercises the profile guard on its `live`
 * branch. No database, no storage, no file access.
 */
export function smoke() {
  const f = SMOKE_FIXTURE;
  const bytes = {
    manifests: Buffer.from(f.bytes.manifests),
    registry: Buffer.from(f.bytes.registry),
    report: Buffer.from(f.bytes.report),
  };
  const verified = verifySeedInputs(bytes, f.pins, f.data);
  const plan = () =>
    planSeedImport({
      verified,
      imageFormats: f.imageFormats,
      snapshot: f.snapshot,
      derivedMobile: f.derivedMobile,
    });
  const first = plan();
  const checks: Record<string, boolean> = {};
  const check = (name: string, ok: boolean) => {
    checks[name] = ok;
    if (!ok) throw new Error(`seed_smoke_failed:${name}`);
  };
  check(
    'plan_creates_all',
    first.counts.CREATE === verified.selected.length && !first.counts.BLOCK,
  );
  check('plan_is_deterministic', plan().planSha256 === first.planSha256);
  const flipped = Buffer.from(bytes.manifests);
  flipped[0] = flipped[0]! ^ 1;
  check(
    'flipped_byte_refused',
    code(() => verifySeedInputs({ ...bytes, manifests: flipped }, f.pins, f.data)) ===
      'input_pin_mismatch:manifests',
  );
  check(
    'real_pins_refuse_synthetic_inputs',
    code(() => verifySeedInputs(bytes)) === 'input_pin_mismatch:manifests',
  );
  const live = (env: Record<string, string>, options = {}) =>
    code(() => resolveProfile(env, 'live', options));
  check('live_read_only_accepted', live(LIVE_ENV, { mutating: false }) === 'no_error');
  check(
    'live_apply_accepted_with_ack',
    live(LIVE_ENV, { planSha: ACK_SHA, ack: ACK_SHA.slice(0, 12) }) === 'no_error',
  );
  for (const [name, env, options] of [
    ['live_refuses_missing_ack', LIVE_ENV, { planSha: ACK_SHA }],
    ['live_refuses_wrong_ack', LIVE_ENV, { planSha: ACK_SHA, ack: 'b'.repeat(12) }],
    ['live_refuses_without_flag', { ...LIVE_ENV, CATALOG_IMPORT_LIVE: '' }, { mutating: false }],
    [
      'live_refuses_non_compose_host',
      { ...LIVE_ENV, DATABASE_URL: LIVE_ENV.DATABASE_URL.replace('@postgres:', '@127.0.0.1:') },
      { mutating: false },
    ],
    [
      'live_refuses_other_database',
      { ...LIVE_ENV, DATABASE_URL: LIVE_ENV.DATABASE_URL.replace('/keyif?', '/keyif_catalog?') },
      { mutating: false },
    ],
    ['live_refuses_other_bucket', { ...LIVE_ENV, S3_BUCKET: 'keyif-catalog' }, { mutating: false }],
    [
      'live_refuses_other_public_url',
      { ...LIVE_ENV, ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog' },
      { mutating: false },
    ],
  ] as const)
    check(name, live(env, options) === 'unexpected_target');
  return {
    ok: true,
    mode: 'smoke',
    records: verified.selected.length,
    plan: {
      counts: first.counts,
      planSha256: first.planSha256,
      uploadPlanSha256: first.uploadPlanSha256,
      objects: first.uploadPlan.length,
    },
    checks,
  };
}
