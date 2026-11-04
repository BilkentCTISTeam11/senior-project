import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, PartialType } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CategoryFieldType, CategoryStatus, type Prisma, Role, RoomType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { categoryReserved, isReservedCategorySlug } from '../catalog/reserved-category';

/** FR-CAT-01: three levels (0, 1, 2). */
const MAX_DEPTH = 2;

class CreateCategoryDto {
  @ApiProperty({ minLength: 2, maxLength: 60 })
  @IsString()
  @Length(2, 60)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, minLength: 2, maxLength: 60, description: 'English name; null or omitted shows the Turkish one' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @Length(2, 60)
  nameEn?: string | null;

  @ApiPropertyOptional({ enum: RoomType, enumName: 'RoomType', isArray: true })
  @ValidateIf((_o, v) => v !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsEnum(RoomType, { each: true })
  @ArrayMaxSize(13)
  roomTypes?: RoomType[];

  @ApiPropertyOptional({ pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', description: 'Generated from the name when omitted' })
  @IsOptional()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  @Length(2, 80)
  slug?: string;

  @ApiPropertyOptional({ nullable: true, description: 'Parent category; omitted or null for a top-level category' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  parentId?: string | null;
}

class UpdateCategoryDto extends PartialType(CreateCategoryDto, { skipNullProperties: false }) {
  @ApiPropertyOptional({ enum: CategoryStatus })
  @IsOptional()
  @IsEnum(CategoryStatus)
  status?: CategoryStatus;
}

class ReorderDto {
  @ApiProperty({ type: [String], description: 'Sibling ids in their new order' })
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  ids!: string[];
}

class FieldDto {
  @ApiProperty({ pattern: '^[a-z][a-z0-9_]{1,39}$' })
  @Matches(/^[a-z][a-z0-9_]{1,39}$/)
  key!: string;

  @ApiProperty({ minLength: 1, maxLength: 60 })
  @IsString()
  @Length(1, 60)
  label!: string;

  @ApiProperty({ enum: CategoryFieldType })
  @IsEnum(CategoryFieldType)
  type!: CategoryFieldType;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Choices for SELECT and MULTI_SELECT' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Length(1, 40, { each: true })
  options?: string[];

  @ApiPropertyOptional({ minimum: 0, maximum: 999 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;
}

class UpdateFieldDto extends PartialType(FieldDto) {}

const TR_FOLD: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', i̇: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };

export const slugify = (name: string): string =>
  name
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşüâîû]|i̇/g, (c) => TR_FOLD[c] ?? c)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'kategori';

const SLUG_TAKEN = { code: 'CATEGORY_SLUG_TAKEN', message: 'Another category uses this URL key.' };

/**
 * A12 Kategoriler ve Taksonomi [FR-ADM-02]: the three-level tree with live counts, create / rename / move /
 * hide / reorder, and the attributes each category expects. A category that holds products or children is
 * never deleted — it can be hidden (it leaves the public tree; its products stay searchable).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('content')
@Controller('admin/categories')
export class AdminCategoriesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Every category (hidden ones included) with product and field counts, tree order' })
  async list() {
    const [rows, counts, live] = await Promise.all([
      this.prisma.category.findMany({
        orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
        include: { _count: { select: { fields: true, children: true } } },
      }),
      this.prisma.product.groupBy({ by: ['categoryId'], where: { deletedAt: null }, _count: { _all: true } }),
      this.prisma.product.groupBy({
        by: ['categoryId'],
        where: { deletedAt: null, status: 'ACTIVE', takenDownAt: null, vendor: { status: 'APPROVED' } },
        _count: { _all: true },
      }),
    ]);
    const all = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    const pub = new Map(live.map((c) => [c.categoryId, c._count._all]));
    return rows.map(({ _count, ...c }) => ({
      ...c,
      products: all.get(c.id) ?? 0,
      liveProducts: pub.get(c.id) ?? 0,
      fields: _count.fields,
      children: _count.children,
    }));
  }

  @Get(':id')
  @ApiOperation({ summary: 'One category with its parent and expected fields' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: { parent: { select: { id: true, name: true } }, fields: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] } },
    });
    if (!category) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
    return category;
  }

  @Post()
  @ApiOperation({ summary: 'Create a category at the end of its siblings' })
  async create(@Body() dto: CreateCategoryDto, @CurrentUser() admin: AuthUser) {
    const parent = dto.parentId ? await this.prisma.category.findUnique({ where: { id: dto.parentId } }) : null;
    if (dto.parentId && !parent) throw new BadRequestException({ code: 'CATEGORY_PARENT', message: 'No such parent category.' });
    if (isReservedCategorySlug(parent?.slug) || isReservedCategorySlug(dto.slug)) throw categoryReserved();
    const depth = parent ? parent.depth + 1 : 0;
    if (depth > MAX_DEPTH) throw new BadRequestException({ code: 'CATEGORY_DEPTH', message: 'Categories have at most three levels.' });
    const slug = dto.slug ?? (await this.freeSlug(slugify(dto.name)));
    try {
      return await this.prisma.$transaction(async (tx) => {
        const last = await tx.category.aggregate({ where: { parentId: parent?.id ?? null }, _max: { sortOrder: true } });
        const category = await tx.category.create({
          data: { name: dto.name.trim(), nameEn: dto.nameEn?.trim() || null, roomTypes: dto.roomTypes ?? [], slug, parentId: parent?.id ?? null, depth, sortOrder: (last._max.sortOrder ?? -1) + 1 },
        });
        await this.audit.record({ actorId: admin.id, action: 'category.create', targetType: 'category', targetId: category.id, targetLabel: category.name, metadata: { parentId: category.parentId, roomTypes: category.roomTypes } }, tx);
        return category;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(SLUG_TAKEN);
      throw err;
    }
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename, change the URL key, move under another parent, or hide / show' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto, @CurrentUser() admin: AuthUser) {
    const category = await this.prisma.category.findUnique({ where: { id } });
    if (!category) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
    const moving = dto.parentId !== undefined && dto.parentId !== category.parentId;
    // CV3-01b: the configurable-module leaf keeps its slug, parent and (HIDDEN) status; no other row takes its slug.
    const reserved = isReservedCategorySlug(category.slug);
    if (
      (reserved && (moving || (dto.slug && dto.slug !== category.slug) || (dto.status && dto.status !== category.status))) ||
      (!reserved && isReservedCategorySlug(dto.slug))
    )
      throw categoryReserved();
    let newDepth = category.depth;
    if (moving) {
      const parent = dto.parentId ? await this.prisma.category.findUnique({ where: { id: dto.parentId } }) : null;
      if (dto.parentId && !parent) throw new BadRequestException({ code: 'CATEGORY_PARENT', message: 'No such parent category.' });
      if (isReservedCategorySlug(parent?.slug)) throw categoryReserved();
      const subtree = await this.subtree(id);
      if (parent && subtree.some((n) => n.id === parent.id)) {
        throw new BadRequestException({ code: 'CATEGORY_CYCLE', message: 'A category cannot move under itself.' });
      }
      newDepth = parent ? parent.depth + 1 : 0;
      const height = Math.max(...subtree.map((n) => n.depth)) - category.depth;
      if (newDepth + height > MAX_DEPTH) throw new BadRequestException({ code: 'CATEGORY_DEPTH', message: 'Categories have at most three levels.' });
    }
    const action = moving
      ? 'category.move'
      : dto.status && dto.status !== category.status
        ? dto.status === CategoryStatus.HIDDEN
          ? 'category.hide'
          : 'category.show'
        : 'category.update';
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.category.update({
          where: { id },
          data: {
            ...(dto.name ? { name: dto.name.trim() } : {}),
            ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn?.trim() || null } : {}),
            ...(dto.roomTypes !== undefined ? { roomTypes: dto.roomTypes } : {}),
            ...(dto.slug ? { slug: dto.slug } : {}),
            ...(dto.status ? { status: dto.status } : {}),
            ...(moving ? { parentId: dto.parentId ?? null, depth: newDepth } : {}),
          },
        });
        if (moving) {
          // The whole subtree keeps its relative depth under the new parent.
          await tx.$executeRaw`
            WITH RECURSIVE sub AS (
              SELECT id, ${newDepth}::int AS d FROM categories WHERE id = ${id}
              UNION ALL
              SELECT c.id, sub.d + 1 FROM categories c JOIN sub ON c.parent_id = sub.id
            )
            UPDATE categories SET depth = sub.d FROM sub WHERE categories.id = sub.id`;
        }
        await this.audit.record(
          {
            actorId: admin.id,
            action,
            targetType: 'category',
            targetId: id,
            targetLabel: updated.name,
            metadata: { before: { name: category.name, nameEn: category.nameEn, roomTypes: category.roomTypes, slug: category.slug, parentId: category.parentId, status: category.status } },
          },
          tx,
        );
        return updated;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(SLUG_TAKEN);
      throw err;
    }
  }

  @Post('reorder')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set the order of siblings (all ids must share one parent)' })
  async reorder(@Body() dto: ReorderDto, @CurrentUser() admin: AuthUser) {
    const rows = await this.prisma.category.findMany({ where: { id: { in: dto.ids } }, select: { id: true, parentId: true } });
    const parents = new Set(rows.map((r) => r.parentId));
    if (rows.length !== dto.ids.length || parents.size > 1) {
      throw new BadRequestException({ code: 'CATEGORY_SIBLINGS', message: 'Reorder siblings of one parent at a time.' });
    }
    await this.prisma.$transaction(async (tx) => {
      for (const [index, id] of dto.ids.entries()) await tx.category.update({ where: { id }, data: { sortOrder: index } });
      await this.audit.record({ actorId: admin.id, action: 'category.reorder', targetType: 'category', targetId: [...parents][0] ?? 'root', metadata: { ids: dto.ids } }, tx);
    });
    return { ids: dto.ids };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an empty category (no products, no children); otherwise hide it' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Locked so a product cannot be filed into it between the check and the delete.
      const [row] = await tx.$queryRaw<{ name: string; slug: string }[]>`SELECT name, slug FROM categories WHERE id = ${id} FOR UPDATE`;
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
      if (isReservedCategorySlug(row.slug)) throw categoryReserved();
      const [products, children] = await Promise.all([tx.product.count({ where: { categoryId: id } }), tx.category.count({ where: { parentId: id } })]);
      if (products > 0 || children > 0) {
        throw new ConflictException({ code: 'CATEGORY_IN_USE', message: 'This category holds products or subcategories; hide it instead.', details: { products, children } });
      }
      await tx.category.delete({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'category.delete', targetType: 'category', targetId: id, targetLabel: row.name }, tx);
    });
  }

  @Post(':id/fields')
  @ApiOperation({ summary: 'Add an expected product field to a category' })
  async addField(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FieldDto, @CurrentUser() admin: AuthUser) {
    const category = await this.prisma.category.findUnique({ where: { id }, select: { name: true } });
    if (!category) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Category not found.' });
    this.assertOptions(dto.type, dto.options);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const field = await tx.categoryField.create({
          data: { categoryId: id, key: dto.key, label: dto.label.trim(), type: dto.type, required: dto.required ?? false, options: dto.options ?? [], sortOrder: dto.sortOrder ?? 0 },
        });
        await this.audit.record({ actorId: admin.id, action: 'category.field_create', targetType: 'category', targetId: id, targetLabel: category.name, metadata: { key: dto.key } }, tx);
        return field;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'FIELD_KEY_TAKEN', message: 'This category already has a field with this key.' });
      throw err;
    }
  }

  @Patch(':id/fields/:fieldId')
  @ApiOperation({ summary: 'Change a field (label, type, required, options, order)' })
  async updateField(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fieldId', ParseUUIDPipe) fieldId: string,
    @Body() dto: UpdateFieldDto,
    @CurrentUser() admin: AuthUser,
  ) {
    const field = await this.prisma.categoryField.findFirst({ where: { id: fieldId, categoryId: id }, include: { category: { select: { name: true } } } });
    if (!field) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Field not found.' });
    this.assertOptions(dto.type ?? field.type, dto.options ?? field.options);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { key, label, ...rest } = dto;
        const updated = await tx.categoryField.update({
          where: { id: fieldId },
          data: { ...rest, ...(key ? { key } : {}), ...(label ? { label: label.trim() } : {}) } satisfies Prisma.CategoryFieldUpdateInput,
        });
        await this.audit.record({ actorId: admin.id, action: 'category.field_update', targetType: 'category', targetId: id, targetLabel: field.category.name, metadata: { key: updated.key } }, tx);
        return updated;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'FIELD_KEY_TAKEN', message: 'This category already has a field with this key.' });
      throw err;
    }
  }

  @Delete(':id/fields/:fieldId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a field' })
  async removeField(@Param('id', ParseUUIDPipe) id: string, @Param('fieldId', ParseUUIDPipe) fieldId: string, @CurrentUser() admin: AuthUser): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const field = await tx.categoryField.findFirst({ where: { id: fieldId, categoryId: id }, include: { category: { select: { name: true } } } });
      if (!field) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Field not found.' });
      await tx.categoryField.delete({ where: { id: fieldId } });
      await this.audit.record({ actorId: admin.id, action: 'category.field_delete', targetType: 'category', targetId: id, targetLabel: field.category.name, metadata: { key: field.key } }, tx);
    });
  }

  private assertOptions(type: CategoryFieldType, options?: string[]): void {
    const choice = type === CategoryFieldType.SELECT || type === CategoryFieldType.MULTI_SELECT;
    if (choice && (!options || options.length === 0)) throw new BadRequestException({ code: 'FIELD_OPTIONS', message: 'Choice fields need at least one option.' });
  }

  private async subtree(id: string): Promise<{ id: string; depth: number }[]> {
    return this.prisma.$queryRaw<{ id: string; depth: number }[]>`
      WITH RECURSIVE sub AS (
        SELECT id, depth FROM categories WHERE id = ${id}
        UNION ALL
        SELECT c.id, c.depth FROM categories c JOIN sub ON c.parent_id = sub.id
      )
      SELECT id, depth FROM sub`;
  }

  /** The generated URL key gets -2, -3… when taken; an explicit one answers 409 instead. */
  private async freeSlug(base: string): Promise<string> {
    const taken = new Set((await this.prisma.category.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((c) => c.slug));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }
}
