import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env } from './env.schema';
import { evidenceProbeUrlBases } from './evidence-storage';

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
    precheckModel: string; buildModel: string; judgeModel: string;
    monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint;
  } {
    return {
      precheckModel: this.get('AI_CAPTURE_PRECHECK_MODEL'),
      buildModel: this.get('AI_CAPTURE_BUILD_MODEL'),
      judgeModel: this.get('AI_CAPTURE_JUDGE_MODEL'),
      monthlyBudgetMicroUsd: BigInt(Math.round(this.get('AI_CAPTURE_MONTHLY_BUDGET_USD') * 1_000_000)),
      vendorMonthlyBudgetMicroUsd: BigInt(Math.round(this.get('AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD') * 1_000_000)),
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
