import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { StepUp } from '../auth/step-up/step-up.guard';
import { type AuthUser } from '../auth/auth.types';
import { SCAN_ADMIN_GRANT_MAX, SCAN_GRANT_ADMIN, VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { isPlatformVendor, PLATFORM_VENDOR_LOCKED } from '../config-lines/platform-owner';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAreas, NotOnPhone } from './admin-access';
import { assertSuperAdmin } from './admin-users.controller';

const HISTORY_MAX = 200;
/** `photoModelChargeKey`: `pm-<runId>-<roundId>`. */
const PHOTO_MODEL_KEY = /^pm-([0-9a-f-]{36})-[0-9a-f-]{36}$/;

class VendorCreditsActionDto {
  @ApiProperty({ type: 'integer', minimum: 1, maximum: SCAN_ADMIN_GRANT_MAX })
  @IsInt()
  @Min(1)
  @Max(SCAN_ADMIN_GRANT_MAX)
  amount!: number;

  @ApiProperty({ minLength: 3, maxLength: 200, description: 'Why; kept in the history and on the audit record.' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 200)
  reason!: string;

  @ApiProperty({ format: 'uuid', description: 'Made once per opened form: the same key again changes nothing.' })
  @IsUUID()
  key!: string;
}

class VendorCreditEntryResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) at!: string;
  @ApiProperty({ description: 'plan, refund, admin (credits in); a kind of work or admin_takeback (credits out)' }) kind!: string;
  @ApiProperty({ type: 'integer', description: 'Above 0: in. Below 0: out.' }) amount!: number;
  @ApiProperty({ description: 'An outgoing entry that was given back' }) refunded!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'The admin, for an admin\'s entry' }) actorName!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, nullable: true }) productId!: string | null;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
}

class VendorCreditsResponse {
  @ApiProperty({ type: 'integer', description: 'What the vendor can spend now' }) balance!: number;
  @ApiProperty({ type: 'integer', description: 'The part that comes from the plan (it expires)' }) plan!: number;
  @ApiProperty({ type: 'integer', description: 'The part an admin gave (it does not expire); the most that can be taken back' }) granted!: number;
  @ApiProperty({ type: 'integer', description: 'The plan\'s monthly credits' }) monthly!: number;
  @ApiProperty({ type: 'integer' }) maxPerAction!: number;
  @ApiProperty({ type: [VendorCreditEntryResponse], description: `The newest ${HISTORY_MAX} entries, newest first` }) history!: VendorCreditEntryResponse[];
}

/**
 * OC-36 (owner, 2026-12-22): an admin gives scan credits to any approved vendor, whatever its plan, and takes unspent ones back.
 * The guards are the plan assignment's: SUPER_ADMIN, step-up, not on the phone, an audit record in the same transaction.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('settings')
@NotOnPhone()
@Controller('admin/vendors/:id/credits')
export class AdminVendorCreditsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly credits: VendorScanCreditsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'A vendor\'s scan credits: balance, plan part, granted part and history' })
  @ApiOkResponse({ type: VendorCreditsResponse })
  async read(@Param('id', ParseUUIDPipe) id: string): Promise<VendorCreditsResponse> {
    await this.vendorName(id);
    return this.view(id);
  }

  @Post('grants')
  @HttpCode(200)
  @StepUp('admin.vendor.credits')
  @ApiOperation({ summary: 'Give credits (SUPER_ADMIN, audited)' })
  @ApiOkResponse({ type: VendorCreditsResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'VENDOR_NOT_APPROVED or SCAN_OPERATION_CONFLICT' })
  async grant(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VendorCreditsActionDto, @CurrentUser() admin: AuthUser): Promise<VendorCreditsResponse> {
    assertSuperAdmin(admin);
    const name = await this.vendorName(id, true);
    await this.credits.adminGrant(id, { amount: dto.amount, reason: dto.reason, actorId: admin.id, operationKey: dto.key }, async (tx) => {
      await this.audit.record({ actorId: admin.id, action: 'vendor.credits_grant', targetType: 'vendor', targetId: id, targetLabel: name, note: dto.reason, metadata: { amount: dto.amount, key: dto.key } }, tx);
    });
    return this.view(id);
  }

  @Post('take-backs')
  @HttpCode(200)
  @StepUp('admin.vendor.credits')
  @ApiOperation({ summary: 'Take unspent granted credits back (SUPER_ADMIN, audited)' })
  @ApiOkResponse({ type: VendorCreditsResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SCAN_TAKEBACK_TOO_MUCH or SCAN_OPERATION_CONFLICT' })
  async takeBack(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VendorCreditsActionDto, @CurrentUser() admin: AuthUser): Promise<VendorCreditsResponse> {
    assertSuperAdmin(admin);
    const name = await this.vendorName(id, true);
    await this.credits.adminTakeBack(id, { amount: dto.amount, reason: dto.reason, actorId: admin.id, operationKey: dto.key }, async (tx) => {
      await this.audit.record({ actorId: admin.id, action: 'vendor.credits_takeback', targetType: 'vendor', targetId: id, targetLabel: name, note: dto.reason, metadata: { amount: dto.amount, key: dto.key } }, tx);
    });
    return this.view(id);
  }

  private async vendorName(id: string, write = false): Promise<string> {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id }, select: { companyName: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    if (write && (await isPlatformVendor(this.prisma, id))) throw new ConflictException(PLATFORM_VENDOR_LOCKED);
    return vendor.companyName;
  }

  private async view(vendorId: string): Promise<VendorCreditsResponse> {
    // Null for a vendor that is not APPROVED: it can spend nothing now, whatever its history says.
    const balance = await this.credits.balance(vendorId);
    const [grants, spends] = await Promise.all([
      this.prisma.vendorScanGrant.findMany({ where: { vendorId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: HISTORY_MAX }),
      this.prisma.vendorScanSpend.findMany({ where: { vendorId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: HISTORY_MAX }),
    ]);
    const runOf = (key: string): string | null => PHOTO_MODEL_KEY.exec(key)?.[1] ?? null;
    const runIds = [...new Set(spends.flatMap((spend) => runOf(spend.operationKey) ?? []))];
    const actorIds = [...new Set([...grants, ...spends].flatMap((row) => row.actorId ?? []))];
    const [runs, actors] = await Promise.all([
      runIds.length ? this.prisma.photoModelRun.findMany({ where: { id: { in: runIds }, vendorId }, select: { id: true, productId: true } }) : [],
      actorIds.length ? this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [],
    ]);
    const products = runs.length ? await this.prisma.product.findMany({ where: { id: { in: runs.flatMap((run) => run.productId ?? []) } }, select: { id: true, name: true } }) : [];
    const names = new Map(actors.map((actor) => [actor.id, actor.name]));
    const productOf = (key: string) => products.find((product) => product.id === runs.find((run) => run.id === runOf(key))?.productId);
    const history: VendorCreditEntryResponse[] = [
      ...grants.map((grant) => ({
        id: grant.id, at: grant.createdAt.toISOString(), kind: grant.kind, amount: grant.amount, refunded: false,
        actorName: grant.actorId ? names.get(grant.actorId) ?? null : null, reason: grant.kind === SCAN_GRANT_ADMIN ? grant.note : null, productId: null, productName: null,
      })),
      ...spends.map((spend) => {
        const product = productOf(spend.operationKey);
        return {
          id: spend.id, at: spend.createdAt.toISOString(), kind: spend.kind, amount: -spend.amount, refunded: spend.status === 'REFUNDED',
          actorName: spend.actorId ? names.get(spend.actorId) ?? null : null, reason: spend.note, productId: product?.id ?? null, productName: product?.name ?? null,
        };
      }),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, HISTORY_MAX);
    return {
      balance: balance?.balance ?? 0, granted: balance?.granted ?? 0, plan: (balance?.balance ?? 0) - (balance?.granted ?? 0), monthly: balance?.monthly ?? 0,
      maxPerAction: SCAN_ADMIN_GRANT_MAX, history,
    };
  }
}
