import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsString, Length } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { EntitlementsService, type UserEntitlements } from '../entitlements/entitlements.service';
import { PrismaService } from '../prisma/prisma.service';

class OnboardingDto {
  @ApiProperty()
  @IsBoolean()
  seen!: boolean;
}

class SwitchPlanDto {
  @ApiProperty({ example: 'user_premium_monthly' })
  @IsString()
  @Length(3, 60)
  planCode!: string;
}

export interface MeResponse {
  id: string;
  email: string;
  name: string;
  role: AuthUser['role'];
  emailVerified: boolean;
  onboardingSeen: boolean;
  locale: string;
  createdAt: string;
  vendor: { id: string; status: string; companyName: string; slug: string } | null;
  entitlements: UserEntitlements;
  consents: { type: string; grantedAt: string; withdrawnAt: string | null }[];
}

/** FR-ACC-11: the profile surface — account, plan and quota status, consents. */
@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'Current account with plan, quota and consent status' })
  async me(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    const [row, entitlements] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        include: {
          vendorProfile: { select: { id: true, status: true, companyName: true, slug: true } },
          consents: { orderBy: { grantedAt: 'desc' } },
        },
      }),
      this.entitlements.forUser(user.id),
    ]);
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      emailVerified: row.emailVerified,
      onboardingSeen: row.onboardingSeen,
      locale: row.locale,
      createdAt: row.createdAt.toISOString(),
      vendor: row.vendorProfile,
      entitlements,
      consents: row.consents.map((c) => ({
        type: c.type,
        grantedAt: c.grantedAt.toISOString(),
        withdrawnAt: c.withdrawnAt?.toISOString() ?? null,
      })),
    };
  }

  @Patch('me/onboarding')
  @HttpCode(204)
  @ApiOperation({ summary: 'Persist the first-run onboarding flag (FR-ACC-10)' })
  async onboarding(@CurrentUser() user: AuthUser, @Body() dto: OnboardingDto): Promise<void> {
    await this.prisma.user.update({ where: { id: user.id }, data: { onboardingSeen: dto.seen } });
  }

  @Post('me/plan')
  @ApiOperation({ summary: 'Switch end-user plan — changes entitlements directly, no payment (FR-SUB-13, CON-02)' })
  switchPlan(@CurrentUser() user: AuthUser, @Body() dto: SwitchPlanDto): Promise<UserEntitlements> {
    return this.entitlements.switchUserPlan(user.id, dto.planCode);
  }
}
