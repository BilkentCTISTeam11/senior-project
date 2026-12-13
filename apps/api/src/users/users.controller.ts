import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Inject, Patch, Post, Res } from '@nestjs/common';
import { type Response } from 'express';
import { ApiAcceptedResponse, ApiBearerAuth, ApiCreatedResponse, ApiDefaultResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, Length } from 'class-validator';
import { IsIn, IsOptional, ValidateIf } from 'class-validator';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from '../auth/auth.controller';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { SwitchPlanResponse } from '../entitlements/dto/entitlements.response';
import { assertSelfServePlan } from '../billing/plan-gate';
import { type RefundQuote } from '../billing/credits.service';
import { EntitlementsService, publicEntitlements, type PublicUserEntitlements } from '../entitlements/entitlements.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProfessionalService } from '../professional/professional.service';
import { PlanAudience, type UserFeature } from '../generated/prisma/client';
import { AccountDeletionService, type AccountDeletionResult } from './account-deletion.service';
import { DeleteAccountDto, DeleteAccountResponse } from './dto/delete-account.dto';
import { MeResponseDto } from './dto/me.response';
import { CAPTURE_CONSENT_REQUIRED_VERSION, CONSENT_POLICY, type ConsentPolicy } from './consent';
import { ConsentsService, type ObjectCaptureConsentStatus } from './consents.service';

class OnboardingDto {
  @ApiProperty()
  @IsBoolean()
  seen!: boolean;
  @ApiPropertyOptional({ enum: ['web', 'mobile'], default: 'web' })
  @IsOptional() @IsIn(['web', 'mobile']) client?: 'web' | 'mobile';
}

class SwitchPlanDto {
  @ApiProperty({ example: 'user_plus_monthly' })
  @IsString()
  @Length(3, 60)
  planCode!: string;
}

class UpdateMeDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 80)
  name?: string;

  @ApiPropertyOptional({ enum: ['tr', 'en'] })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['tr', 'en'])
  locale?: 'tr' | 'en';
}

export interface MeResponse {
  id: string;
  email: string;
  name: string;
  role: AuthUser['role'];
  emailVerified: boolean;
  onboardingSeen: boolean;
  onboardingSeenMobile: boolean;
  locale: string;
  createdAt: string;
  /** M9-1a: per-account feature flags; a client treats a response without it as "none". */
  features: UserFeature[];
  /** PRO-V1-1: an admin-approved professional profile (the badge); payment never sets it. */
  verifiedProfessional: boolean;
  vendor: { id: string; status: string; companyName: string; slug: string } | null;
  entitlements: PublicUserEntitlements;
  consents: { type: string; grantedAt: string; withdrawnAt: string | null; textVersion: number | null }[];
  /** The text version a person's active row needs per consent type (M9-3b: the four detector types are additive). */
  consentRequirements: { CAPTURE: number; DETECTOR: number; OBJECT_PHOTOS: number; OBJECT_PHOTOS_GEN: number; TRAINING: number };
  /**
   * OC-05 / OC-08 part 4: the OBJECT_CAPTURE versions from the policy (a sibling of `consentRequirements`, whose shape clients compare
   * as is), and whether the consent step can work at all: `enabled` (evidence storage on) and `grantable` (the latest text would be
   * accepted). A client shows the step only when both are true (OC-06 06b).
   */
  objectCaptureConsent: ObjectCaptureConsentStatus;
}

/** FR-ACC-11: the profile surface — account, plan and quota status, consents. */
@ApiTags('users')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('users')
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    @Inject(CAPTURE_CONSENT_REQUIRED_VERSION) private readonly requiredConsentVersion: number,
    @Inject(CONSENT_POLICY) private readonly consentPolicy: ConsentPolicy,
    private readonly accountDeletion: AccountDeletionService,
    private readonly consents: ConsentsService,
    private readonly professional: ProfessionalService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'Current account with plan, quota and consent status' })
  @ApiOkResponse({ type: MeResponseDto })
  async me(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    return this.getMe(user.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update current profile name or locale (FR-ACC-06)' })
  @ApiOkResponse({ type: MeResponseDto })
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto): Promise<MeResponse> {
    if (dto.name === undefined && dto.locale === undefined) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Provide a name or locale.',
      });
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { name: dto.name, locale: dto.locale },
    });
    return this.getMe(user.id);
  }

  private async getMe(userId: string): Promise<MeResponse> {
    const [row, entitlements, verifiedProfessional] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        include: {
          vendorMembership: {
            select: { vendor: { select: { id: true, status: true, companyName: true, slug: true } } },
          },
          consents: { orderBy: { grantedAt: 'desc' } },
        },
      }),
      this.entitlements.forUser(userId),
      this.professional.isVerified(userId),
    ]);
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      emailVerified: row.emailVerified,
      onboardingSeen: row.onboardingSeen,
      onboardingSeenMobile: row.onboardingSeenMobile,
      locale: row.locale,
      createdAt: row.createdAt.toISOString(),
      features: row.features,
      verifiedProfessional,
      vendor: row.vendorMembership?.vendor ?? null,
      entitlements: publicEntitlements(entitlements),
      consentRequirements: {
        CAPTURE: this.requiredConsentVersion,
        DETECTOR: this.consentPolicy.required.DETECTOR,
        OBJECT_PHOTOS: this.consentPolicy.required.OBJECT_PHOTOS,
        OBJECT_PHOTOS_GEN: this.consentPolicy.required.OBJECT_PHOTOS_GEN,
        TRAINING: this.consentPolicy.required.TRAINING,
      },
      objectCaptureConsent: (() => {
        // `grantable` answers "would my grant be accepted": the text must be grantable and the person must be an approved
        // vendor's member, as the grant route's guards require.
        const status = this.consents.objectCaptureStatus(row.locale, row.consents);
        const mayGrant = row.role === 'VENDOR_USER' && row.vendorMembership?.vendor.status === 'APPROVED';
        return { ...status, grantable: status.grantable && mayGrant };
      })(),
      consents: row.consents.map((c) => ({
        type: c.type,
        grantedAt: c.grantedAt.toISOString(),
        withdrawnAt: c.withdrawnAt?.toISOString() ?? null,
        textVersion: c.textVersion,
      })),
    };
  }

  @Patch('me/onboarding')
  @CustomerOnly()
  @HttpCode(204)
  @ApiOperation({ summary: 'Persist the first-run onboarding flag (FR-ACC-10)' })
  @ApiNoContentResponse()
  async onboarding(@CurrentUser() user: AuthUser, @Body() dto: OnboardingDto): Promise<void> {
    await this.prisma.user.update({ where: { id: user.id }, data: dto.client === 'mobile' ? { onboardingSeenMobile: dto.seen } : { onboardingSeen: dto.seen } });
  }

  // POST, not DELETE: a body on DELETE is dropped by proxies, and the password must never travel in the URL.
  @Post('me/delete')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(202)
  @ApiOperation({
    summary: 'Delete the current account (M9-3D): re-authenticates with the password, revokes sessions, purges crops and 3D models, anonymises the account; erased for good after 30 days',
  })
  @ApiAcceptedResponse({ type: DeleteAccountResponse })
  async deleteMe(
    @CurrentUser() user: AuthUser,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountDeletionResult> {
    const result = await this.accountDeletion.request(user.id, dto.password);
    // The web client's refresh cookie is revoked server-side already; clear it in the browser too.
    res.clearCookie(REFRESH_COOKIE, { path: REFRESH_COOKIE_PATH });
    return result;
  }

  /**
   * S6 §4.9 (owner Q3): while payments are off a customer can only go to the default free plan (cancel / downgrade); a paid
   * plan answers PLAN_ADMIN_ONLY (admins assign it with `POST /admin/users/:id/plan`). The response carries the refund quote
   * of the plan being left (display only, no money moves).
   */
  @Post('me/plan')
  @CustomerOnly()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Switch to the default free plan (paid plans are admin-assigned while payments are off); returns the refund quote' })
  @ApiCreatedResponse({ type: SwitchPlanResponse })
  async switchPlan(@CurrentUser() user: AuthUser, @Body() dto: SwitchPlanDto): Promise<PublicUserEntitlements & { refundQuote: RefundQuote | null }> {
    const plan = await this.prisma.planDefinition.findUnique({ where: { code: dto.planCode } });
    // A hidden plan (an admin-made or retired row) is not offered at all: unknown, before the admin-only gate.
    if (!plan || plan.audience !== PlanAudience.END_USER || !(plan.isPublic || plan.isDefault)) {
      throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
    }
    assertSelfServePlan(plan);
    // A free plan other than the default one (an admin-made plan) is not self-service either.
    if (!plan.isDefault) throw new ForbiddenException({ code: 'PLAN_ADMIN_ONLY', message: 'This plan is assigned by the Renoda team.' });
    return publicEntitlements(await this.entitlements.switchUserPlan(user.id, dto.planCode));
  }
}
