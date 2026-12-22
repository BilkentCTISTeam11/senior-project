import { BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { StepUp } from '../auth/step-up/step-up.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { type CommerceCommissionRule, Role } from '../generated/prisma/client';
import { OptionalNotNull, Raw } from '../homes/dto/optional-fields';
import { PrismaService } from '../prisma/prisma.service';
import { COMMERCE_COMMISSION_AUDIT_TARGET, commissionScopeKey, DEFAULT_COMMISSION_BPS, MIN_COMMISSION_BPS } from './commission';

const setAction = 'commerce.commission.set';
const resetAction = 'commerce.commission.reset';
export const financePageSize = 25;

export class FinancePageQuery {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 1000, default: 1 })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    return typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  })
  @IsInt() @Min(1) @Max(1000)
  page = 1;
}

class RulesQuery extends FinancePageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @OptionalNotNull() @IsUUID() vendorId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @OptionalNotNull() @IsUUID() categoryId?: string;
}

class CommissionUpdateDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' }) @OptionalNotNull() @IsUUID() vendorId?: string;
  @ApiPropertyOptional({ type: String, format: 'uuid' }) @OptionalNotNull() @IsUUID() categoryId?: string;
  @ApiProperty({ type: Number, nullable: true, minimum: MIN_COMMISSION_BPS, maximum: DEFAULT_COMMISSION_BPS })
  @Raw() @ValidateIf((_obj, value: unknown) => value !== null) @IsInt() @Min(MIN_COMMISSION_BPS) @Max(DEFAULT_COMMISSION_BPS)
  rateBps!: number | null;
  @ApiProperty({ type: Number, minimum: 0, maximum: 2147483647 })
  @Raw() @IsInt() @Min(0) @Max(2147483647)
  expectedRevision!: number;
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => typeof obj.note === 'string' ? obj.note.trim() : obj.note)
  @IsString() @Length(3, 500)
  note!: string;
}

class RuleStateResponse {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty({ type: String, nullable: true }) vendorId!: string | null;
  @ApiProperty({ type: String, nullable: true }) categoryId!: string | null;
  @ApiProperty({ type: Number, nullable: true }) rateBps!: number | null;
  @ApiProperty({ type: Number }) revision!: number;
}

class CommissionRuleResponse extends RuleStateResponse {
  @ApiProperty({ type: String, nullable: true }) vendorName!: string | null;
  @ApiProperty({ type: String, nullable: true }) categoryName!: string | null;
}

class CommissionRulesResponse {
  @ApiProperty({ type: Number }) defaultRateBps!: number;
  @ApiProperty({ type: [CommissionRuleResponse] }) items!: CommissionRuleResponse[];
  @ApiProperty({ type: Boolean }) hasNext!: boolean;
}

class CommissionHistoryEntry {
  @ApiProperty() id!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: Number, nullable: true }) previousRateBps!: number | null;
  @ApiProperty({ type: Number, nullable: true }) rateBps!: number | null;
  @ApiProperty({ type: Number }) previousRevision!: number;
  @ApiProperty({ type: Number }) revision!: number;
}

class CommissionHistoryResponse {
  @ApiProperty({ type: [CommissionHistoryEntry] }) items!: CommissionHistoryEntry[];
  @ApiProperty({ type: Boolean }) hasNext!: boolean;
}

function ruleState(rule: Pick<CommerceCommissionRule, 'id' | 'vendorId' | 'categoryId' | 'rateBps' | 'revision'>): RuleStateResponse {
  const { id, vendorId, categoryId, rateBps, revision } = rule;
  return { id, vendorId, categoryId, rateBps, revision };
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/commerce/commission-rules')
export class CommissionController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: CommissionRulesResponse })
  async list(@Query() query: RulesQuery) {
    const rows = await this.prisma.commerceCommissionRule.findMany({
      where: { vendorId: query.vendorId?.toLowerCase(), categoryId: query.categoryId?.toLowerCase() },
      orderBy: { scopeKey: 'asc' }, skip: (query.page - 1) * financePageSize, take: financePageSize + 1,
    });
    const page = rows.slice(0, financePageSize);
    const vendorIds = page.flatMap((row) => row.vendorId ? [row.vendorId] : []);
    const categoryIds = page.flatMap((row) => row.categoryId ? [row.categoryId] : []);
    const [vendors, categories] = await Promise.all([
      this.prisma.vendorProfile.findMany({ where: { id: { in: vendorIds } }, select: { id: true, companyName: true } }),
      this.prisma.category.findMany({ where: { id: { in: categoryIds } }, select: { id: true, name: true } }),
    ]);
    const vendorNames = new Map(vendors.map((row) => [row.id, row.companyName]));
    const categoryNames = new Map(categories.map((row) => [row.id, row.name]));
    return {
      defaultRateBps: DEFAULT_COMMISSION_BPS,
      hasNext: rows.length > financePageSize,
      items: page.map((row) => ({
        ...ruleState(row),
        vendorName: row.vendorId ? vendorNames.get(row.vendorId) ?? null : null,
        categoryName: row.categoryId ? categoryNames.get(row.categoryId) ?? null : null,
      })),
    };
  }

  @Put()
  @StepUp('admin.commerce.commission')
  @ApiOkResponse({ type: RuleStateResponse })
  update(@CurrentUser() admin: AuthUser, @Body() dto: CommissionUpdateDto) {
    const vendorId = dto.vendorId?.toLowerCase() ?? null;
    const categoryId = dto.categoryId?.toLowerCase() ?? null;
    if (vendorId === null && categoryId === null) throw new BadRequestException({ code: 'COMMERCE_COMMISSION_SCOPE' });
    const scopeKey = commissionScopeKey(vendorId, categoryId);
    const changed = () => new ConflictException({ code: 'COMMERCE_COMMISSION_CHANGED', message: 'Reload the rule and try again.' });

    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.commerceCommissionRule.findUnique({ where: { scopeKey } });
      const revision = previous?.revision ?? 0;
      const rateBps = dto.rateBps;
      if (revision !== dto.expectedRevision) throw changed();
      if ((previous?.rateBps ?? null) === rateBps) {
        return previous ? ruleState(previous) : { id: null, vendorId, categoryId, rateBps: null, revision: 0 };
      }
      if (rateBps !== null) {
        if (vendorId && !(await tx.vendorProfile.findUnique({ where: { id: vendorId }, select: { id: true } }))) {
          throw new NotFoundException('Vendor not found.');
        }
        if (categoryId && !(await tx.category.findFirst({
          where: { id: categoryId, children: { none: {} } }, select: { id: true },
        }))) {
          throw new BadRequestException({ code: 'COMMERCE_COMMISSION_CATEGORY', message: 'Select a leaf category.' });
        }
      }

      const nextRevision = revision + 1;
      if (previous) {
        const update = await tx.commerceCommissionRule.updateMany({
          where: { id: previous.id, revision }, data: { rateBps, revision: nextRevision },
        });
        if (update.count !== 1) throw changed();
      } else {
        const insert = await tx.commerceCommissionRule.createMany({
          data: [{ scopeKey, vendorId, categoryId, rateBps, revision: nextRevision }], skipDuplicates: true,
        });
        if (insert.count !== 1) throw changed();
      }
      const rule = await tx.commerceCommissionRule.findUniqueOrThrow({ where: { scopeKey } });
      await this.audit.record({
        actorId: admin.id, action: rateBps === null ? resetAction : setAction, targetType: COMMERCE_COMMISSION_AUDIT_TARGET,
        targetId: rule.id, note: dto.note,
        metadata: { vendorId, categoryId, previousRateBps: previous?.rateBps ?? null, rateBps, previousRevision: revision, revision: nextRevision },
      }, tx);
      return ruleState(rule);
    });
  }

  @Get(':id/history')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: CommissionHistoryResponse })
  async history(@Param('id', ParseUUIDPipe) id: string, @Query() query: FinancePageQuery) {
    const rule = await this.prisma.commerceCommissionRule.findUnique({ where: { id }, select: { id: true } });
    if (!rule) throw new NotFoundException('Commission rule not found.');
    const rows = await this.prisma.adminAuditLog.findMany({
      where: { targetType: COMMERCE_COMMISSION_AUDIT_TARGET, targetId: id, action: { in: [setAction, resetAction] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * financePageSize, take: financePageSize + 1,
      select: { id: true, actorId: true, note: true, createdAt: true, metadata: true },
    });
    return {
      hasNext: rows.length > financePageSize,
      items: rows.slice(0, financePageSize).map(({ metadata, ...entry }) => {
        const rates = metadata as Pick<CommissionHistoryEntry, 'previousRateBps' | 'rateBps' | 'previousRevision' | 'revision'>;
        return { ...entry, previousRateBps: rates.previousRateBps, rateBps: rates.rateBps, previousRevision: rates.previousRevision, revision: rates.revision };
      }),
    };
  }
}
