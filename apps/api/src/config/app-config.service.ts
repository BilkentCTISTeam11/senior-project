import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { judgeBandLimitsOf, type JudgeBandLimits } from '../capture-ai/judge-band';
import type { RefineSettings } from '../capture-ai/refine-plan';
import type { ReviewGateSettings } from '../capture-ai/review-gate';
import { type Env, photoModelVendorIdsOf, submitTestUserIdsOf } from './env.schema';
import { evidenceProbeUrlBases } from './evidence-storage';
import { privateBucketCredentials, type PrivateS3Options } from './private-storage.config';

export interface ConsentEvidenceKey {
  /** First 8 hex characters of the key's SHA-256: names the key in `consent_evidence.key_id` without revealing it. */
  id: string;
  key: string;
}
const DEV_CONSENT_EVIDENCE_KEY = 'dev-only-consent-evidence-key-not-for-production';
const keyWithId = (key: string): ConsentEvidenceKey => ({ id: createHash('sha256').update(key).digest('hex').slice(0, 8), key });

/** Typed façade over ConfigService; the only place raw env names appear. */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  get isProduction(): boolean {
    return this.get('NODE_ENV') === 'production';
  }

  get ai(): {
    model: string; key: string; baseUrl: string; monthlyBudgetMicroUsd: bigint; leaseTtlSeconds: number;
    draftDailyLimit: number;
  } {
    return {
      model: this.get('AI_MODEL'),
      key: this.get('ANTHROPIC_API_KEY'),
      baseUrl: this.get('AI_BASE_URL') || 'https://api.anthropic.com',
      monthlyBudgetMicroUsd: BigInt(Math.round(this.get('AI_MONTHLY_BUDGET_USD') * 1_000_000)),
      leaseTtlSeconds: this.get('AI_LEASE_TTL_SECONDS'),
      draftDailyLimit: this.get('AI_DRAFT_DAILY_LIMIT'),
    };
  }

  /**
   * OC-04: the capture features' models and ceilings, kept apart from `ai` so nothing an existing feature reads changes. The client
   * reads it only for a capture feature.
   */
  get aiCapture(): {
    precheckModel: string; buildModel: string; judgeModel: string; refineModel: string;
    monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint; buildMonthlyBudgetMicroUsd: bigint;
  } {
    return {
      precheckModel: this.get('AI_CAPTURE_PRECHECK_MODEL'),
      buildModel: this.get('AI_CAPTURE_BUILD_MODEL'),
      judgeModel: this.get('AI_CAPTURE_JUDGE_MODEL'),
      // OC-11 slice 2a: a config built by hand without the key reads the judge's model (the same default).
      refineModel: this.get('AI_CAPTURE_REFINE_MODEL') || this.get('AI_CAPTURE_JUDGE_MODEL'),
      monthlyBudgetMicroUsd: BigInt(Math.round(this.get('AI_CAPTURE_MONTHLY_BUDGET_USD') * 1_000_000)),
      vendorMonthlyBudgetMicroUsd: BigInt(Math.round(this.get('AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD') * 1_000_000)),
      // A config built by hand without the key (a test, an older caller) reads 0, builds off: the judge and the pre-check, which
      // never use it, must not throw on it.
      buildMonthlyBudgetMicroUsd: BigInt(Math.round((Number(this.get('AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD') ?? 0) || 0) * 1_000_000)),
    };
  }

  /**
   * OC-10a part 5 (spec D11): the photo model job's switch and its caps per product. The runner (part 7) enrols and claims only
   * while `enabled`, and the caps bind a product over all of its runs (parts 7 and 9).
   */
  get photoModel(): {
    enabled: boolean; maxRounds: number; productBudgetMicroUsd: bigint; allowedVendorIds: readonly string[]; frameFromPhotos: boolean;
    /** OC-17: the DETAILED engine's switch and its own vendor list. Optional so that a config built by hand reads "off, nobody". */
    detailedEnabled?: boolean; detailedVendorIds?: readonly string[];
    /** OC-17 part A2: where the forma language reference lies (`PHOTO_MODEL_FORMA_SPEC_PATH`); absent: DETAILED is offered to nobody. */
    formaSpecPath?: string | null;
  } {
    return {
      formaSpecPath: this.get('PHOTO_MODEL_FORMA_SPEC_PATH') ?? null,
      // OC-17 (spec §4): DETAILED is off by default and open to nobody until both are set.
      detailedEnabled: this.get('PHOTO_MODEL_DETAILED_ENABLED') === true,
      detailedVendorIds: photoModelVendorIdsOf(this.get('PHOTO_MODEL_DETAILED_VENDOR_IDS')) ?? [],
      enabled: this.get('PHOTO_MODEL_ENABLED'),
      // OC-10a part 8b: the frame layer measured against the product photos (default off).
      frameFromPhotos: this.get('PHOTO_MODEL_FRAME_FROM_PHOTOS'),
      // OC-10a part 7: the vendors the route is open for; empty = nobody (the first opening is the owner's own vendor).
      allowedVendorIds: photoModelVendorIdsOf(this.get('PHOTO_MODEL_VENDOR_IDS')) ?? [],
      maxRounds: this.get('PHOTO_MODEL_MAX_ROUNDS'),
      productBudgetMicroUsd: BigInt(Math.round(this.get('PHOTO_MODEL_PRODUCT_BUDGET_USD') * 1_000_000)),
    };
  }

  /** OC-08 08b-1: whether the capture judge's runner may enrol and claim (`CAPTURE_JUDGE_ENABLED`, default false). */
  get captureJudgeEnabled(): boolean {
    return this.get('CAPTURE_JUDGE_ENABLED');
  }

  /** OC-08c: whether the pre-check route may call the model (`CAPTURE_PRECHECK_ENABLED`, default false). */
  get capturePrecheckEnabled(): boolean {
    return this.get('CAPTURE_PRECHECK_ENABLED');
  }

  /** OC-08d: whether the leave-check route may call the model (`CAPTURE_LEAVE_CHECK_ENABLED`, default false). */
  get captureLeaveCheckEnabled(): boolean {
    return this.get('CAPTURE_LEAVE_CHECK_ENABLED');
  }

  /** OC-12 "Onaya gönder" (test only): the switch, the allow-list and the folder. Never on in production (env.schema refuses it). */
  get productCaptureSubmitTest(): { enabled: boolean; userIds: readonly string[]; dir: string | undefined } {
    return {
      enabled: this.get('PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED') && !this.isProduction,
      userIds: submitTestUserIdsOf(this.get('PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS')) ?? [],
      dir: this.get('PRODUCT_CAPTURE_SUBMIT_TEST_DIR'),
    };
  }

  /**
   * OC-12 §20.3 (test only): the capture AI route's switch, its allow-list (the "Onaya gönder" test accounts) and the
   * experiment ledger. Never on in production (env.schema refuses it).
   */
  get productCaptureAiTest(): { enabled: boolean; userIds: readonly string[]; ledger: string | undefined } {
    return {
      enabled: this.get('PRODUCT_CAPTURE_AI_TEST_ENABLED') && !this.isProduction,
      userIds: submitTestUserIdsOf(this.get('PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS')) ?? [],
      ledger: this.get('OC12_LEDGER')?.trim() || undefined,
    };
  }

  /** OC-12 S7a: whether the test-stack skeleton route answers (`PRODUCT_DEPTH_CAPTURE_API_ENABLED`, default false). */
  get productDepthCaptureApiEnabled(): boolean {
    return this.get('PRODUCT_DEPTH_CAPTURE_API_ENABLED');
  }

  /** OC-19: whether the phone scan's write routes answer (`OBJECT_CAPTURE_SCAN_ENABLED`, default false). */
  get objectCaptureScanEnabled(): boolean {
    return this.get('OBJECT_CAPTURE_SCAN_ENABLED');
  }

  /** OC-08 08b-2: the limits of the vendor's three-step band (`CAPTURE_JUDGE_BAND_LIMITS`); null (the default) means no band. */
  get captureJudgeBandLimits(): JudgeBandLimits | null {
    const limits = judgeBandLimitsOf(this.get('CAPTURE_JUDGE_BAND_LIMITS'));
    return limits === 'INVALID' ? null : limits;
  }

  /** OC-11 part A: the score gate's settings (`CAPTURE_REVIEW_GATE`, default off; the line; the wait). */
  get captureReviewGate(): ReviewGateSettings {
    return {
      mode: this.get('CAPTURE_REVIEW_GATE'),
      scoreLine: this.get('CAPTURE_REVIEW_GATE_SCORE'),
      waitMinutes: this.get('CAPTURE_REVIEW_GATE_WAIT_MINUTES'),
    };
  }

  /** OC-11 slice 2a: the refinement layer's settings (`CAPTURE_REFINE*`, default off). A missing value reads as off. */
  get captureRefine(): RefineSettings {
    const usd = (name: 'CAPTURE_REFINE_SCAN_CAP_USD' | 'CAPTURE_REFINE_MONTHLY_BUDGET_USD') => BigInt(Math.round((Number(this.get(name) ?? 0) || 0) * 1_000_000));
    return {
      mode: this.get('CAPTURE_REFINE') ?? 'off',
      tiers: (this.get('CAPTURE_REFINE_TIERS') ?? 'T1').split(',') as RefineSettings['tiers'],
      maxSteps: this.get('CAPTURE_REFINE_MAX_STEPS') ?? 3,
      evidenceWaitMinutes: this.get('CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES') ?? 8,
      scanCapMicroUsd: usd('CAPTURE_REFINE_SCAN_CAP_USD'),
      vendorDaily: this.get('CAPTURE_REFINE_VENDOR_DAILY') ?? 10,
      monthlyBudgetMicroUsd: usd('CAPTURE_REFINE_MONTHLY_BUDGET_USD'),
    };
  }

  /** AI-19 F: the dev/phone layout-capture directory (validated by `validateEnv`), or null when off. */
  get layoutCaptureDir(): string | null {
    const dir = this.get('AI_CAPTURE_LAYOUT_DIR')?.trim();
    return dir && !this.isProduction ? dir : null;
  }

  get isTest(): boolean {
    return this.get('NODE_ENV') === 'test';
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.get('LOG_LEVEL');
  }

  get port(): number {
    return this.get('API_PORT');
  }

  get publicUrl(): string {
    return this.get('API_PUBLIC_URL');
  }

  get webUrl(): string {
    return this.get('WEB_PUBLIC_URL');
  }

  get corsOrigins(): string[] {
    return this.get('CORS_ORIGINS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  get redisUrl(): string {
    return this.get('REDIS_URL');
  }

  get jwt(): {
    accessSecret: string;
    refreshSecret: string;
    accessTtl: string;
    refreshTtl: string;
  } {
    return {
      accessSecret: this.get('JWT_ACCESS_SECRET'),
      refreshSecret: this.get('JWT_REFRESH_SECRET'),
      accessTtl: this.get('JWT_ACCESS_TTL'),
      refreshTtl: this.get('JWT_REFRESH_TTL'),
    };
  }

  /**
   * M9-3D: the HMAC keys for consent-evidence user hashes. `current` signs new rows; `previous` (after a rotation) is only used
   * to find old rows. Production has no default (the env schema refuses to boot without one); other environments use a fixed dev key.
   */
  get consentEvidenceKeys(): { current: ConsentEvidenceKey; previous: ConsentEvidenceKey | null } {
    const current = this.get('CONSENT_EVIDENCE_HMAC_KEY') ?? DEV_CONSENT_EVIDENCE_KEY;
    const previous = this.get('CONSENT_EVIDENCE_HMAC_KEY_PREVIOUS');
    return { current: keyWithId(current), previous: previous ? keyWithId(previous) : null };
  }

  get s3(): {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
    publicUrl: string;
  } {
    return {
      endpoint: this.get('S3_ENDPOINT'),
      region: this.get('S3_REGION'),
      bucket: this.get('S3_BUCKET'),
      accessKeyId: this.get('S3_ACCESS_KEY_ID'),
      secretAccessKey: this.get('S3_SECRET_ACCESS_KEY'),
      forcePathStyle: this.get('S3_FORCE_PATH_STYLE'),
      publicUrl: this.get('ASSET_PUBLIC_URL'),
    };
  }

  /**
   * OC-05: the private capture-evidence bucket and its own key pair, or null when evidence is off. Only `EvidenceStorage`
   * reads it; the endpoint and region are the shared S3 ones (the main bucket's name and key are not included).
   */
  get evidenceStorage(): {
    endpoint: string;
    region: string;
    forcePathStyle: boolean;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    publicUrl: string;
    /** Extra public URL bases (S3_EVIDENCE_PROBE_URLS) the start-up check also reads anonymously. */
    probeUrlBases: string[];
  } | null {
    const bucket = this.get('S3_EVIDENCE_BUCKET');
    if (!bucket) return null;
    return {
      endpoint: this.get('S3_ENDPOINT'),
      region: this.get('S3_REGION'),
      forcePathStyle: this.get('S3_FORCE_PATH_STYLE'),
      bucket,
      accessKeyId: this.get('S3_EVIDENCE_ACCESS_KEY_ID'),
      secretAccessKey: this.get('S3_EVIDENCE_SECRET_ACCESS_KEY'),
      publicUrl: this.get('ASSET_PUBLIC_URL'),
      probeUrlBases: evidenceProbeUrlBases(this.get('S3_EVIDENCE_PROBE_URLS')),
    };
  }

  /** M9-1a §4: the private bucket, or null when `S3_PRIVATE_BUCKET` is unset (the feature is off). */
  get privateS3(): PrivateS3Options | null {
    const credentials = privateBucketCredentials({
      NODE_ENV: this.get('NODE_ENV'),
      S3_BUCKET: this.get('S3_BUCKET'),
      S3_ACCESS_KEY_ID: this.get('S3_ACCESS_KEY_ID'),
      S3_SECRET_ACCESS_KEY: this.get('S3_SECRET_ACCESS_KEY'),
      S3_PRIVATE_BUCKET: this.get('S3_PRIVATE_BUCKET'),
      S3_PRIVATE_ACCESS_KEY_ID: this.get('S3_PRIVATE_ACCESS_KEY_ID'),
      S3_PRIVATE_SECRET_ACCESS_KEY: this.get('S3_PRIVATE_SECRET_ACCESS_KEY'),
    });
    if (!credentials) return null;
    return {
      ...credentials,
      endpoint: this.get('S3_ENDPOINT'),
      region: this.get('S3_REGION'),
      forcePathStyle: this.get('S3_FORCE_PATH_STYLE'),
      production: this.isProduction,
    };
  }

  get mail(): {
    provider: Env['MAIL_PROVIDER'];
    from: string;
    smtpHost: string;
    smtpPort: number;
    resendApiKey: string;
  } {
    return {
      provider: this.get('MAIL_PROVIDER'),
      from: this.get('MAIL_FROM'),
      smtpHost: this.get('SMTP_HOST'),
      smtpPort: this.get('SMTP_PORT'),
      resendApiKey: this.get('RESEND_API_KEY'),
    };
  }

  get assetBudget(): { maxTriangles: number; maxFileBytes: number; maxTexturePx: number } {
    return {
      maxTriangles: this.get('ASSET_MAX_TRIANGLES'),
      maxFileBytes: this.get('ASSET_MAX_FILE_BYTES'),
      maxTexturePx: this.get('ASSET_MAX_TEXTURE_PX'),
    };
  }

  get freeTier(): {
    userRooms: number;
    userDesigns: number;
    userPlacements: number;
    vendorListings: number;
  } {
    return {
      userRooms: this.get('PLAN_FREE_USER_ROOMS'),
      userDesigns: this.get('PLAN_FREE_USER_DESIGNS'),
      userPlacements: this.get('PLAN_FREE_USER_PLACEMENTS'),
      vendorListings: this.get('PLAN_FREE_VENDOR_LISTINGS'),
    };
  }
}
