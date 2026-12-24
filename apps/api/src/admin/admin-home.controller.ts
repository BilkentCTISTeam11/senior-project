import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsDateString, IsEnum, IsObject, IsOptional, IsString, IsUUID, Length, MaxLength, ValidateIf } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly, isDisplayOnlyVendorSlug } from '../catalog/display-only';
import { HomeService, stateOf, validateConfig } from '../catalog/home.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { HomeModuleStatus, HomeModuleType, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class CreateModuleDto {
  @ApiProperty({ enum: HomeModuleType })
  @IsEnum(HomeModuleType)
  type!: HomeModuleType;

  @ApiProperty({ minLength: 2, maxLength: 80 })
  @IsString()
  @Length(2, 80)
  title!: string;

  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  subtitle?: string;

  @ApiPropertyOptional({ description: 'Type-specific content, validated per type' })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

class UpdateModuleDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 })
  @IsOptional()
  @IsString()
  @Length(2, 80)
  title?: string;

  @ApiPropertyOptional({ maxLength: 160, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(160)
  subtitle?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: HomeModuleStatus })
  @IsOptional()
  @IsEnum(HomeModuleStatus)
  status?: HomeModuleStatus;

  @ApiPropertyOptional({ nullable: true, description: '"Yayını planla": the module shows from this moment' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  startsAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  endsAt?: string | null;
}

class ReorderDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  ids!: string[];
}

/**
 * A13 Ana Sayfa Kürasyonu [FR-ADM-03]: the Discover page's sections — order, draft / active / archived, a time
 * window ("Yayını planla"), a preview and the pre-publication checks (images, offline products, expired modules).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('content')
@Controller('admin/home-modules')
export class AdminHomeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly home: HomeService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Modules (archived last) with their live state and the publication checks' })
  async list() {
    const now = new Date();
    const modules = await this.prisma.homeModule.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    const shown = modules.filter((m) => m.status !== HomeModuleStatus.ARCHIVED);
    const productIds = [
      ...new Set(shown.flatMap((m) => (m.type === HomeModuleType.EDITORS_PICK ? (((m.config as Record<string, unknown>).productIds as string[]) ?? []) : []))),
    ];
    const vendorIds = [
      ...new Set(shown.flatMap((m) => (m.type === HomeModuleType.FEATURED_VENDORS ? (((m.config as Record<string, unknown>).vendorIds as string[]) ?? []) : []))),
    ];
    const [products, vendors] = await Promise.all([
      productIds.length
        ? this.prisma.product.findMany({
            where: { id: { in: productIds } },
            select: { id: true, name: true, status: true, deletedAt: true, takenDownAt: true, vendor: { select: { slug: true, status: true } }, ...DISPLAY_ONLY_PRODUCT_SELECT, _count: { select: { images: true } } },
          })
        : [],
      vendorIds.length ? this.prisma.vendorProfile.findMany({ where: { id: { in: vendorIds } }, select: { id: true, slug: true, companyName: true, status: true } }) : [],
    ]);
    // A display product (ABO) and the open catalogue are never promoted: the page leaves them out (HomeService), so they count here.
    const offline = (p: (typeof products)[number]) => isDisplayOnly(p) || p.status !== 'ACTIVE' || p.deletedAt || p.takenDownAt || p.vendor.status !== 'APPROVED';
    return {
      modules: [...shown, ...modules.filter((m) => m.status === HomeModuleStatus.ARCHIVED)].map((m) => ({ ...m, state: stateOf(m, now) })),
      // Names for the editors' pickers; ids that no longer exist are missing here.
      lookup: { products: products.map((p) => ({ id: p.id, name: p.name, live: !offline(p) })), vendors: vendors.map(({ slug: _slug, ...v }) => v) },
      checks: {
        missingImages: products.filter((p) => p._count.images === 0).length,
        offlineProducts: products.filter(offline).length + vendors.filter((v) => v.status !== 'APPROVED' || isDisplayOnlyVendorSlug(v.slug)).length,
        expiredModules: shown.filter((m) => stateOf(m, now) === 'EXPIRED').length,
      },
    };
  }

  @Get('preview')
  @ApiOperation({ summary: 'The page as it would look with drafts included (archived and expired modules left out)' })
  async preview() {
    const now = new Date();
    const modules = await this.prisma.homeModule.findMany({
      where: { status: { in: [HomeModuleStatus.ACTIVE, HomeModuleStatus.DRAFT] } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return this.home.resolve(modules.filter((m) => stateOf(m, now) !== 'EXPIRED'), now);
  }

  @Post()
  @ApiOperation({ summary: 'Add a module as a draft at the end' })
  async create(@Body() dto: CreateModuleDto, @CurrentUser() admin: AuthUser) {
    const config = validateConfig(dto.type, dto.config);
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.homeModule.aggregate({ _max: { sortOrder: true } });
      const created = await tx.homeModule.create({
        data: { type: dto.type, title: dto.title.trim(), subtitle: dto.subtitle?.trim() || null, config, sortOrder: (last._max.sortOrder ?? -1) + 1, updatedById: admin.id },
      });
      await this.audit.record({ actorId: admin.id, action: 'home.create', targetType: 'home_module', targetId: created.id, targetLabel: created.title, metadata: { type: created.type } }, tx);
      return created;
    });
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit, publish (ACTIVE), schedule (startsAt/endsAt), unpublish (DRAFT) or archive' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModuleDto, @CurrentUser() admin: AuthUser) {
    const current = await this.prisma.homeModule.findUnique({ where: { id } });
    if (!current) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Module not found.' });
    const config = dto.config ? validateConfig(current.type, dto.config) : undefined;
    const startsAt = dto.startsAt === undefined ? current.startsAt : dto.startsAt ? new Date(dto.startsAt) : null;
    const endsAt = dto.endsAt === undefined ? current.endsAt : dto.endsAt ? new Date(dto.endsAt) : null;
    if (startsAt && endsAt && startsAt >= endsAt) throw new BadRequestException({ code: 'HOME_WINDOW', message: 'The end must be after the start.' });
    const data: Prisma.HomeModuleUpdateInput = {
      ...(dto.title ? { title: dto.title.trim() } : {}),
      ...(dto.subtitle !== undefined ? { subtitle: dto.subtitle?.trim() || null } : {}),
      ...(config ? { config } : {}),
      ...(dto.status ? { status: dto.status } : {}),
      startsAt,
      endsAt,
      updatedById: admin.id,
    };
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.homeModule.update({ where: { id }, data });
      const action =
        dto.status && dto.status !== current.status ? `home.${dto.status.toLowerCase()}` : dto.startsAt !== undefined || dto.endsAt !== undefined ? 'home.schedule' : 'home.update';
      await this.audit.record(
        { actorId: admin.id, action, targetType: 'home_module', targetId: id, targetLabel: updated.title, metadata: { status: updated.status, startsAt: updated.startsAt?.toISOString() ?? null, endsAt: updated.endsAt?.toISOString() ?? null } },
        tx,
      );
      return { ...updated, state: stateOf(updated) };
    });
  }

  @Post('reorder')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set the order of the modules ("Sürükleyerek sırala")' })
  async reorder(@Body() dto: ReorderDto, @CurrentUser() admin: AuthUser) {
    const count = await this.prisma.homeModule.count({ where: { id: { in: dto.ids } } });
    if (count !== dto.ids.length) throw new BadRequestException({ code: 'HOME_REORDER', message: 'Unknown module in the order.' });
    await this.prisma.$transaction(async (tx) => {
      for (const [index, id] of dto.ids.entries()) await tx.homeModule.update({ where: { id }, data: { sortOrder: index } });
      await this.audit.record({ actorId: admin.id, action: 'home.reorder', targetType: 'home_module', targetId: 'home', metadata: { ids: dto.ids } }, tx);
    });
    return { ids: dto.ids };
  }
}
