import { Transform } from 'class-transformer';
import { IsArray } from 'class-validator';
import { assertCaptureKeys, assertRanges, parseCaptureKeys } from './proxy-fields';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, PartialType } from '@nestjs/swagger';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AnchorType, AssetStatus, FixtureType, type Prisma, ProductStatus, ProxyMeshStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { allPassed, GlbError, inspectGlb, proxyChecks, type ProxyChecks, type SizeRangesCm, sizeWithin } from './glb-inspect';

const MAX_PROXY_BYTES = 10 * 1024 * 1024;

export class ProxyMeshFields {
  @ApiPropertyOptional({ type: [String], description: "Live canonical capture keys; multipart accepts JSON or comma-separated keys" })
  @IsOptional()
  @Transform(({ value }) => parseCaptureKeys(value))
  @IsArray()
  @IsString({ each: true })
  captureKeys?: string[];

  @ApiProperty({ pattern: '^[a-z0-9-]{3,40}$', description: 'Stable code, e.g. "koltuk-box-soft"' })
  @Matches(/^[a-z0-9-]{3,40}$/)
  code!: string;

  @ApiProperty({ minLength: 2, maxLength: 80, description: 'Shown in the library, e.g. "Koltuk / Box-soft"' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== '')
  @IsUUID()
  categoryId?: string | null;

  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) widthMinCm!: number;
  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) widthMaxCm!: number;
  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) depthMinCm!: number;
  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) depthMaxCm!: number;
  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) heightMinCm!: number;
  @ApiProperty({ minimum: 1, maximum: 2000 }) @IsInt() @Min(1) @Max(2000) heightMaxCm!: number;

  @ApiProperty({ enum: AnchorType })
  @IsEnum(AnchorType)
  anchorType!: AnchorType;

  @ApiPropertyOptional({ enum: FixtureType, default: FixtureType.NONE })
  @IsOptional()
  @IsEnum(FixtureType)
  fixtureType?: FixtureType;
}

class UpdateProxyMeshDto extends PartialType(ProxyMeshFields) {
  @ApiPropertyOptional({ enum: [ProxyMeshStatus.ACTIVE, ProxyMeshStatus.ARCHIVED] })
  @IsOptional()
  @IsIn([ProxyMeshStatus.ACTIVE, ProxyMeshStatus.ARCHIVED])
  status?: ProxyMeshStatus;
}

class ListProxyMeshesQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: ProxyMeshStatus })
  @IsOptional()
  @IsEnum(ProxyMeshStatus)
  status?: ProxyMeshStatus;

  @ApiPropertyOptional({ maxLength: 80, description: 'Name, code or category' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

const rangesOf = (m: SizeRangesCm): SizeRangesCm => ({
  widthMinCm: m.widthMinCm,
  widthMaxCm: m.widthMaxCm,
  depthMinCm: m.depthMinCm,
  depthMaxCm: m.depthMaxCm,
  heightMinCm: m.heightMinCm,
  heightMaxCm: m.heightMaxCm,
});


/**
 * A23 Proxy Mesh Kütüphanesi [FR-ADM-06]: the team's placeholder templates — list, upload, edit, archive.
 * Each upload is read (glTF JSON only) and checked for normals, pivot, size range and mobile weight; a template
 * that fails a check is INVALID and cannot be activated. Automatic mesh generation is out of scope (K7).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/proxy-meshes')
export class AdminProxyMeshesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Templates with counts per status and how many listings would use each one' })
  async list(@Query() query: ListProxyMeshesQuery) {
    const q = query.q?.trim();
    const where: Prisma.ProxyMeshTemplateWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { code: { contains: q.toLowerCase() } }, { category: { name: { contains: q, mode: 'insensitive' } } }] }
        : {}),
    };
    const [rows, total, groups] = await Promise.all([
      this.prisma.proxyMeshTemplate.findMany({
        where,
        orderBy: [{ status: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: { category: { select: { id: true, name: true } } },
      }),
      this.prisma.proxyMeshTemplate.count({ where }),
      this.prisma.proxyMeshTemplate.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    // "Kullanım": live listings in the template's category that have no validated 3D model of their own.
    const categoryIds = [...new Set(rows.map((r) => r.categoryId).filter((id): id is string => Boolean(id)))];
    const usage = categoryIds.length
      ? await this.prisma.product.groupBy({
          by: ['categoryId'],
          where: {
            categoryId: { in: categoryIds },
            status: ProductStatus.ACTIVE,
            deletedAt: null,
            takenDownAt: null,
            assets: { none: { isCurrent: true, status: AssetStatus.VALIDATED } },
          },
          _count: { _all: true },
        })
      : [];
    const usageBy = new Map(usage.map((u) => [u.categoryId, u._count._all]));
    const counts = { all: 0, ACTIVE: 0, INVALID: 0, ARCHIVED: 0 } as Record<'all' | ProxyMeshStatus, number>;
    for (const g of groups) {
      counts[g.status] = g._count._all;
      counts.all += g._count._all;
    }
    const page = paged(
      rows.map(({ glbKey: _key, ...r }) => ({ ...r, usage: r.categoryId ? (usageBy.get(r.categoryId) ?? 0) : 0 })),
      total,
      query,
    );
    return { ...page, counts };
  }

  @Get(':id/link')
  @ApiOperation({ summary: 'A 5-minute link to the template GLB for the preview' })
  async link(@Param('id', ParseUUIDPipe) id: string) {
    const mesh = await this.prisma.proxyMeshTemplate.findUnique({ where: { id }, select: { glbKey: true } });
    if (!mesh) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Template not found.' });
    return { url: await this.storage.presignGet(mesh.glbKey) };
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PROXY_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, captureKeys: { type: 'string', description: 'JSON array or comma-separated canonical capture keys' } } } })
  @ApiOperation({ summary: 'Add a template: GLB (≤ 10 MB) plus its fields as form fields; checks decide ACTIVE/INVALID' })
  async create(@Body() dto: ProxyMeshFields, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() admin: AuthUser) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the GLB in the "file" field.' });
    assertRanges(dto);
    assertCaptureKeys(dto.captureKeys ?? []);
    const { glb, checks } = this.read(file.buffer, file.size, rangesOf(dto), dto.anchorType);
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    if (await this.prisma.proxyMeshTemplate.count({ where: { code: dto.code } })) {
      throw new ConflictException({ code: 'PROXY_CODE_TAKEN', message: 'Another template uses this code.' });
    }
    const key = this.storage.newKey('proxy-meshes', 'glb');
    await this.storage.put(key, file.buffer, 'model/gltf-binary', 'public, max-age=31536000, immutable');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const mesh = await tx.proxyMeshTemplate.create({
          data: {
            ...rangesOf(dto),
            code: dto.code,
            captureKeys: dto.captureKeys ?? [],
            name: dto.name.trim(),
            categoryId: dto.categoryId || null,
            anchorType: dto.anchorType,
            fixtureType: dto.fixtureType ?? FixtureType.NONE,
            glbKey: key,
            fileSize: file.size,
            triangleCount: glb.triangles,
            boundsWidth: glb.size.width,
            boundsDepth: glb.size.depth,
            boundsHeight: glb.size.height,
            checks: { ...checks },
            status: allPassed(checks) ? ProxyMeshStatus.ACTIVE : ProxyMeshStatus.INVALID,
            createdById: admin.id,
          },
        });
        await this.audit.record({ actorId: admin.id, action: 'proxy_mesh.create', targetType: 'proxy_mesh', targetId: mesh.id, targetLabel: mesh.name, metadata: { checks: { ...checks } } }, tx);
        const { glbKey: _key, ...row } = mesh;
        return row;
      });
    } catch (err) {
      await this.storage.delete(key).catch(() => undefined);
      // The unique index decides when two uploads race for one code.
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'PROXY_CODE_TAKEN', message: 'Another template uses this code.' });
      throw err;
    }
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit fields, archive, or reactivate (only when every check passes)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProxyMeshDto, @CurrentUser() admin: AuthUser) {
    const mesh = await this.prisma.proxyMeshTemplate.findUnique({ where: { id } });
    if (!mesh) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Template not found.' });
    const ranges = { ...rangesOf(mesh), ...pickRanges(dto) };
    assertRanges(ranges);
    if (dto.captureKeys !== undefined) assertCaptureKeys(dto.captureKeys);
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    const anchor = dto.anchorType ?? mesh.anchorType;
    // New size ranges re-run the range check on the stored measurements; the file checks stay as uploaded.
    const checks: ProxyChecks = {
      ...(mesh.checks as unknown as ProxyChecks),
      bounds: sizeWithin({ width: mesh.boundsWidth, depth: mesh.boundsDepth, height: mesh.boundsHeight }, ranges),
    };
    const valid = allPassed(checks);
    let status = mesh.status;
    if (dto.status === ProxyMeshStatus.ARCHIVED) status = ProxyMeshStatus.ARCHIVED;
    else if (dto.status === ProxyMeshStatus.ACTIVE) {
      if (!valid) throw new ConflictException({ code: 'PROXY_INVALID', message: 'A template that fails a check cannot be activated.' });
      status = ProxyMeshStatus.ACTIVE;
    } else if (mesh.status !== ProxyMeshStatus.ARCHIVED) status = valid ? ProxyMeshStatus.ACTIVE : ProxyMeshStatus.INVALID;

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.proxyMeshTemplate.update({
        where: { id },
        data: {
          ...ranges,
          ...(dto.captureKeys !== undefined ? { captureKeys: dto.captureKeys } : {}),
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId || null } : {}),
          anchorType: anchor,
          ...(dto.fixtureType ? { fixtureType: dto.fixtureType } : {}),
          checks: { ...checks },
          status,
        },
      });
      await this.audit.record(
        { actorId: admin.id, action: status === ProxyMeshStatus.ARCHIVED && mesh.status !== status ? 'proxy_mesh.archive' : 'proxy_mesh.update', targetType: 'proxy_mesh', targetId: id, targetLabel: updated.name, metadata: { from: mesh.status, to: status } },
        tx,
      );
      const { glbKey: _key, ...row } = updated;
      return row;
    });
  }

  @Post(':id/file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PROXY_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Replace the template GLB; the checks run again' })
  async replaceFile(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() admin: AuthUser) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the GLB in the "file" field.' });
    const mesh = await this.prisma.proxyMeshTemplate.findUnique({ where: { id } });
    if (!mesh) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Template not found.' });
    const { glb, checks } = this.read(file.buffer, file.size, rangesOf(mesh), mesh.anchorType);
    const key = this.storage.newKey('proxy-meshes', 'glb');
    await this.storage.put(key, file.buffer, 'model/gltf-binary', 'public, max-age=31536000, immutable');
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.proxyMeshTemplate.update({
        where: { id },
        data: {
          glbKey: key,
          fileSize: file.size,
          triangleCount: glb.triangles,
          boundsWidth: glb.size.width,
          boundsDepth: glb.size.depth,
          boundsHeight: glb.size.height,
          checks: { ...checks },
          status: mesh.status === ProxyMeshStatus.ARCHIVED ? mesh.status : allPassed(checks) ? ProxyMeshStatus.ACTIVE : ProxyMeshStatus.INVALID,
        },
      });
      await this.audit.record({ actorId: admin.id, action: 'proxy_mesh.file', targetType: 'proxy_mesh', targetId: id, targetLabel: row.name, metadata: { checks: { ...checks } } }, tx);
      return row;
    });
    await this.storage.delete(mesh.glbKey).catch(() => undefined);
    const { glbKey: _key, ...row } = updated;
    return row;
  }

  private read(buffer: Buffer, size: number, ranges: SizeRangesCm, anchor: AnchorType) {
    try {
      const glb = inspectGlb(buffer);
      return { glb, checks: proxyChecks(glb, size, ranges, anchor) };
    } catch (err) {
      if (err instanceof GlbError) throw new BadRequestException({ code: err.code, message: err.message });
      throw err;
    }
  }

  private async assertCategory(id: string): Promise<void> {
    if (!(await this.prisma.category.count({ where: { id } }))) {
      throw new BadRequestException({ code: 'CATEGORY_UNKNOWN', message: 'No such category.' });
    }
  }
}

function pickRanges(dto: Partial<SizeRangesCm>): Partial<SizeRangesCm> {
  const out: Partial<SizeRangesCm> = {};
  for (const key of ['widthMinCm', 'widthMaxCm', 'depthMinCm', 'depthMaxCm', 'heightMinCm', 'heightMaxCm'] as const) {
    if (dto[key] !== undefined) out[key] = dto[key];
  }
  return out;
}
