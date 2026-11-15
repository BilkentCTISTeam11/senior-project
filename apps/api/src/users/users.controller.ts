import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Patch, Post, Res } from '@nestjs/common';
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
import { UserEntitlementsResponse } from '../entitlements/dto/entitlements.response';
import { EntitlementsService, type UserEntitlements } from '../entitlements/entitlements.service';
import { PrismaService } from '../prisma/prisma.service';
import { type UserFeature } from '../generated/prisma/client';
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
  @ApiProperty({ example: 'user_premium_monthly' })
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
  vendor: { id: string; status: string; companyName: string; slug: string } | null;
  entitlements: UserEntitlements;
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
    const [row, entitlements] = await Promise.all([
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
      vendor: row.vendorMembership?.vendor ?? null,
      entitlements,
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

  @Post('me/plan')
  @CustomerOnly()
  @ApiOperation({ summary: 'Switch end-user plan — changes entitlements directly, no payment (FR-SUB-13, CON-02)' })
  @ApiCreatedResponse({ type: UserEntitlementsResponse })
  switchPlan(@CurrentUser() user: AuthUser, @Body() dto: SwitchPlanDto): Promise<UserEntitlements> {
    return this.entitlements.switchUserPlan(user.id, dto.planCode);
  }
}
