import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMinSize, IsBoolean, ValidateIf, IsArray, IsEnum, IsOptional, IsString, Length } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AnchorType, FixtureType, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const KINDS = { anchor: 'anchor', fixture: 'fixture' } as const;
type Kind = keyof typeof KINDS;

class UpdateTypeDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 60 })
  @IsOptional()
  @IsString()
  @Length(1, 60)
  label?: string;

  @ApiPropertyOptional({ enum: AnchorType, isArray: true, description: 'Fixtures only: the anchors a fixture fits' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(AnchorType, { each: true })
  compatibleAnchors?: AnchorType[];
}

export class RuleDto {
  @ApiProperty({ enum: AnchorType })
  @IsEnum(AnchorType)
  defaultAnchor!: AnchorType;

  @ApiPropertyOptional({ enum: FixtureType, default: FixtureType.NONE })
  @IsOptional()
  @IsEnum(FixtureType)
  defaultFixture?: FixtureType;

  @ApiProperty({ enum: AnchorType, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(AnchorType, { each: true })
  allowedAnchors!: AnchorType[];

  @ApiPropertyOptional({ type: Boolean })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  carriesItems?: boolean;
}

/**
 * A22 Anchor ve Fixture Sözlüğü [FR-ADM-02]: the placement types are code (editor and scene engine use them), so
 * they are neither added nor archived here (K7/?E); the team edits their display names, which anchors a fixture
 * fits, and the expected placement per category — A11 flags listings that do not match.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/placement')
export class AdminPlacementController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Types with their listing and template counts, category rules with mismatches, categories' })
  async overview() {
    const live = { kind: 'OBJECT' as const, deletedAt: null };
    const [types, byAnchor, byFixture, meshAnchor, meshFixture, rules, categories, mismatches] = await Promise.all([
      this.prisma.placementType.findMany({ orderBy: [{ kind: 'asc' }, { code: 'asc' }] }),
      this.prisma.product.groupBy({ by: ['anchorType'], where: live, _count: { _all: true } }),
      this.prisma.product.groupBy({ by: ['fixtureType'], where: live, _count: { _all: true } }),
      this.prisma.proxyMeshTemplate.groupBy({ by: ['anchorType'], where: { status: { not: 'ARCHIVED' } }, _count: { _all: true } }),
      this.prisma.proxyMeshTemplate.groupBy({ by: ['fixtureType'], where: { status: { not: 'ARCHIVED' } }, _count: { _all: true } }),
      this.prisma.categoryPlacementRule.findMany({ include: { category: { select: { id: true, name: true, slug: true, depth: true } } } }),
      this.prisma.category.findMany({ orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, depth: true, parentId: true, status: true } }),
      this.prisma.$queryRaw<{ category_id: string; products: number; mismatched: number }[]>`
        SELECT r.category_id, count(p.id)::int AS products,
               count(p.id) FILTER (WHERE NOT (p.anchor_type = ANY (r.allowed_anchors)))::int AS mismatched
          FROM category_placement_rules r
          LEFT JOIN products p ON p.category_id = r.category_id AND p.kind = 'OBJECT' AND p.deleted_at IS NULL
         GROUP BY r.category_id`,
    ]);
    const count = <K extends string>(rows: ({ _count: { _all: number } } & Record<K, string>)[], key: K, code: string) =>
      rows.find((r) => r[key] === code)?._count._all ?? 0;
    const stats = new Map(mismatches.map((m) => [m.category_id, m]));
    const parents = new Set(categories.map((c) => c.parentId));
    return {
      anchors: types
        .filter((t) => t.kind === 'anchor')
        .map((t) => ({ ...t, products: count(byAnchor, 'anchorType', t.code), proxyMeshes: count(meshAnchor, 'anchorType', t.code) })),
      fixtures: types
        .filter((t) => t.kind === 'fixture')
        .map((t) => ({ ...t, products: count(byFixture, 'fixtureType', t.code), proxyMeshes: count(meshFixture, 'fixtureType', t.code) })),
      rules: rules.map((r) => ({ ...r, products: stats.get(r.categoryId)?.products ?? 0, mismatched: stats.get(r.categoryId)?.mismatched ?? 0 })),
      categories: categories.map((c) => ({ ...c, isLeaf: c.status === 'ACTIVE' && !parents.has(c.id) })),
    };
  }

  @Patch('types/:kind/:code')
  @ApiOperation({ summary: 'Rename a placement type; for fixtures, set the anchors it fits' })
  async updateType(
    @Param('kind', new ParseEnumPipe(KINDS)) kind: Kind,
    @Param('code') code: string,
    @Body() dto: UpdateTypeDto,
    @CurrentUser() admin: AuthUser,
  ) {
    if (kind === 'anchor' && dto.compatibleAnchors) {
      throw new BadRequestException({ code: 'PLACEMENT_FIELD', message: 'Only fixtures have compatible anchors.' });
    }
    const existing = await this.prisma.placementType.findUnique({ where: { kind_code: { kind, code } } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Placement type not found.' });
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.placementType.update({
        where: { kind_code: { kind, code } },
        data: { ...(dto.label ? { label: dto.label.trim() } : {}), ...(dto.compatibleAnchors ? { compatibleAnchors: [...new Set(dto.compatibleAnchors)] } : {}) },
      });
      await this.audit.record(
        { actorId: admin.id, action: 'placement.type_update', targetType: 'placement_type', targetId: `${kind}:${code}`, targetLabel: updated.label, metadata: { before: { label: existing.label, compatibleAnchors: existing.compatibleAnchors } } },
        tx,
      );
      return updated;
    });
  }

  @Put('rules/:categoryId')
  @ApiOperation({ summary: 'Set the expected placement of a category (the default must be one of the allowed anchors)' })
  async setRule(@Param('categoryId', ParseUUIDPipe) categoryId: string, @Body() dto: RuleDto, @CurrentUser() admin: AuthUser) {
    const allowed = [...new Set(dto.allowedAnchors)];
    if (!allowed.includes(dto.defaultAnchor)) {
      throw new BadRequestException({ code: 'PLACEMENT_DEFAULT', message: 'The default anchor must be one of the allowed anchors.' });
    }
    const category = await this.prisma.category.findUnique({ where: { id: categoryId }, select: { name: true } });
    if (!category) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
    return this.prisma.$transaction(async (tx) => {
      const data = { defaultAnchor: dto.defaultAnchor, defaultFixture: dto.defaultFixture ?? FixtureType.NONE, allowedAnchors: allowed, ...(dto.carriesItems !== undefined ? { carriesItems: dto.carriesItems } : {}) };
      const rule = await tx.categoryPlacementRule.upsert({ where: { categoryId }, create: { categoryId, ...data }, update: data });
      await this.audit.record({ actorId: admin.id, action: 'placement.rule_set', targetType: 'category', targetId: categoryId, targetLabel: category.name, metadata: { ...data, carriesItems: rule.carriesItems } }, tx);
      return rule;
    });
  }

  @Delete('rules/:categoryId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the expected placement of a category' })
  async deleteRule(@Param('categoryId', ParseUUIDPipe) categoryId: string, @CurrentUser() admin: AuthUser): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.categoryPlacementRule.deleteMany({ where: { categoryId } });
      if (removed.count === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No rule for this category.' });
      const category = await tx.category.findUnique({ where: { id: categoryId }, select: { name: true } });
      await this.audit.record({ actorId: admin.id, action: 'placement.rule_delete', targetType: 'category', targetId: categoryId, targetLabel: category?.name }, tx);
    });
  }
}
