import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, Matches, IsBoolean, IsISO8601, ValidateIf, IsArray, IsEnum, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { RECESS_MAX_DEPTH, RECESS_MIN_DEPTH, SOFT_SEAT_MAX_FRACTION, SOFT_SEAT_MIN_FRACTION } from '@keyif/scene-engine';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AnchorType, FixtureType, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { categoryReserved, isReservedCategorySlug } from '../catalog/reserved-category';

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

export class PlacementRuleDto {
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

  @ApiPropertyOptional({ type: Boolean, description: 'CV2-09a1: the category may host recessed guests. Omitted preserves.' })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  acceptsRecessed?: boolean;

  @ApiPropertyOptional({ type: Number, nullable: true, maximum: RECESS_MAX_DEPTH, description: 'CV2-09a1: fallback recess depth in metres (0.005 <= d <= 1.5) for authored RECTANGLE assets (a CIRCLE asset never inherits it: ceiling depth is per asset). null clears; omitted preserves.' })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(RECESS_MIN_DEPTH)
  @Max(RECESS_MAX_DEPTH)
  defaultRecessDepth?: number | null;

  @ApiPropertyOptional({ type: String, isArray: true, description: 'Task 63: guest category slugs a floor host of this category accepts without carriesItems (cushions on a sofa). Omitted preserves; [] clears.' })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(8)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { each: true })
  softHostGuests?: string[];

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: SOFT_SEAT_MIN_FRACTION, maximum: SOFT_SEAT_MAX_FRACTION, description: 'Task 63: seat plane as a fraction of the model height. null clears; omitted preserves.' })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(SOFT_SEAT_MIN_FRACTION)
  @Max(SOFT_SEAT_MAX_FRACTION)
  softHostSeatFraction?: number | null;

  @ApiPropertyOptional({ description: 'CV2-09a1: updatedAt of the rule as loaded; a stale value is refused with 409 RULE_REVISION_STALE. Omitted keeps the unconditional write (best effort, no row lock).' })
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string;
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
               -- An empty allowed list means "the product decides" (CV3-01b mutfak-modulu): nothing can mismatch it.
               count(p.id) FILTER (WHERE cardinality(r.allowed_anchors) > 0 AND NOT (p.anchor_type = ANY (r.allowed_anchors)))::int AS mismatched
          FROM category_placement_rules r
          LEFT JOIN products p ON p.category_id = r.category_id AND p.kind = 'OBJECT' AND p.deleted_at IS NULL
         GROUP BY r.category_id`,
    ]);
    // Product rows are OBJECT only (`live`), whose dimensions are required positive finite by products_dims_positive_finite; the anchor and fixture columns are NOT NULL.
    const count = <K extends string>(rows: ({ _count: { _all: number } } & Record<K, string | null>)[], key: K, code: string) =>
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
  async setRule(@Param('categoryId', ParseUUIDPipe) categoryId: string, @Body() dto: PlacementRuleDto, @CurrentUser() admin: AuthUser) {
    const allowed = [...new Set(dto.allowedAnchors)];
    if (!allowed.includes(dto.defaultAnchor)) {
      throw new BadRequestException({ code: 'PLACEMENT_DEFAULT', message: 'The default anchor must be one of the allowed anchors.' });
    }
    const category = await this.prisma.category.findUnique({ where: { id: categoryId }, select: { name: true, slug: true } });
    if (!category) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
    // CV3-01b: the configurable-module leaf's rule (no anchors: the module type decides) is fixed by the system.
    if (isReservedCategorySlug(category.slug)) throw categoryReserved();
    return this.prisma.$transaction(async (tx) => {
      if (dto.expectedUpdatedAt !== undefined) {
        const current = await tx.categoryPlacementRule.findUnique({ where: { categoryId }, select: { updatedAt: true } });
        if (current && current.updatedAt.getTime() !== Date.parse(dto.expectedUpdatedAt)) {
          throw new ConflictException({ code: 'RULE_REVISION_STALE', message: 'This rule changed since it was loaded. Reload and try again.', details: { currentUpdatedAt: current.updatedAt.toISOString() } });
        }
      }
      // Task 63: soft-host guests must be real leaf categories, and guests and fraction are set or cleared together
      // (judged on the resulting rule, so a one-sided edit of an existing rule is refused too).
      if (dto.softHostGuests !== undefined || dto.softHostSeatFraction !== undefined) {
        const current = await tx.categoryPlacementRule.findUnique({ where: { categoryId }, select: { softHostGuests: true, softHostSeatFraction: true } });
        const guests = [...new Set(dto.softHostGuests ?? current?.softHostGuests ?? [])];
        const fraction = dto.softHostSeatFraction !== undefined ? dto.softHostSeatFraction : (current?.softHostSeatFraction ?? null);
        if ((guests.length > 0) !== (fraction !== null)) {
          throw new BadRequestException({ code: 'PLACEMENT_SOFT_HOST', message: 'Soft-host guests and the seat fraction must be set or cleared together.' });
        }
        if (dto.softHostGuests !== undefined && guests.length) {
          const leaves = await tx.category.findMany({ where: { slug: { in: guests }, children: { none: {} } }, select: { slug: true } });
          const known = new Set(leaves.map((c) => c.slug));
          const unknown = guests.filter((g) => !known.has(g));
          if (unknown.length) throw new BadRequestException({ code: 'PLACEMENT_SOFT_HOST_GUEST', message: `Unknown leaf categories: ${unknown.join(', ')}.`, details: { unknown } });
        }
      }
      // Only the new recess fields preserve on omission; the old anchor/fixture semantics are unchanged.
      const data = {
        defaultAnchor: dto.defaultAnchor,
        defaultFixture: dto.defaultFixture ?? FixtureType.NONE,
        allowedAnchors: allowed,
        ...(dto.carriesItems !== undefined ? { carriesItems: dto.carriesItems } : {}),
        ...(dto.acceptsRecessed !== undefined ? { acceptsRecessed: dto.acceptsRecessed } : {}),
        ...(dto.defaultRecessDepth !== undefined ? { defaultRecessDepth: dto.defaultRecessDepth } : {}),
        ...(dto.softHostGuests !== undefined ? { softHostGuests: [...new Set(dto.softHostGuests)] } : {}),
        ...(dto.softHostSeatFraction !== undefined ? { softHostSeatFraction: dto.softHostSeatFraction } : {}),
      };
      const rule = await tx.categoryPlacementRule.upsert({ where: { categoryId }, create: { categoryId, ...data }, update: data });
      await this.audit.record({ actorId: admin.id, action: 'placement.rule_set', targetType: 'category', targetId: categoryId, targetLabel: category.name, metadata: { ...data, carriesItems: rule.carriesItems, acceptsRecessed: rule.acceptsRecessed, defaultRecessDepth: rule.defaultRecessDepth, softHostGuests: rule.softHostGuests, softHostSeatFraction: rule.softHostSeatFraction } }, tx);
      return rule;
    });
  }

  @Delete('rules/:categoryId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the expected placement of a category' })
  async deleteRule(@Param('categoryId', ParseUUIDPipe) categoryId: string, @CurrentUser() admin: AuthUser): Promise<void> {
    const reserved = await this.prisma.category.findUnique({ where: { id: categoryId }, select: { slug: true } });
    if (isReservedCategorySlug(reserved?.slug)) throw categoryReserved();
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.categoryPlacementRule.deleteMany({ where: { categoryId } });
      if (removed.count === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No rule for this category.' });
      const category = await tx.category.findUnique({ where: { id: categoryId }, select: { name: true } });
      await this.audit.record({ actorId: admin.id, action: 'placement.rule_delete', targetType: 'category', targetId: categoryId, targetLabel: category?.name }, tx);
    });
  }
}
