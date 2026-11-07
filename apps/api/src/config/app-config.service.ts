import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env } from './env.schema';
import { privateBucketCredentials, type PrivateS3Options } from './private-storage.config';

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
